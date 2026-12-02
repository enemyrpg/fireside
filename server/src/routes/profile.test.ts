import { Writable } from 'node:stream';
import { authMeResponseSchema, errorResponseSchema, type AuthMeResponse } from '@fireside/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { SESSION_COOKIE } from '../auth/cookie.js';
import type { Database } from '../db/index.js';
import { users } from '../db/schema.js';
import { testConfig, testDatabase } from '../test-utils.js';
import { createPasswordHasher } from '../users/password.js';
import { createUser, FIRST_USER_ID, setPasswordHash } from '../users/users.js';

// PATCH /api/v1/auth/me: the user's own number format (contract 1.43.0).
// `null` follows the server default (`LOCALE`, served by /health).

const HOST = 'localhost:3100';
const ORIGIN = `http://${HOST}`;
const PASSWORD = 'correct horse battery';
const hasher = createPasswordHasher({ params: { memory: 64, passes: 1, parallelism: 1 } });

describe('PATCH /api/v1/auth/me', () => {
  let database: Database;
  let app: FastifyInstance;
  let logs: string[];

  beforeEach(() => {
    database = testDatabase();
    logs = [];
    app = buildApp({
      db: database,
      config: testConfig({ LOG_LEVEL: 'info' }),
      logStream: new Writable({
        write(chunk: Buffer, _encoding, callback) {
          logs.push(chunk.toString());
          callback();
        },
      }),
      dashboard: { auth: { hasher } },
    });
  });
  afterEach(() => app.close());

  const send = (method: 'GET' | 'PATCH', options: InjectOptions & { token?: string } = {}) =>
    app.inject({
      method,
      url: '/api/v1/auth/me',
      ...options,
      headers: {
        host: HOST,
        ...(method === 'GET' ? {} : { origin: ORIGIN }),
        ...(options.token === undefined ? {} : { cookie: `${SESSION_COOKIE}=${options.token}` }),
        ...options.headers,
      },
    });
  const patch = (numberLocale: unknown, token?: string) =>
    send('PATCH', { payload: { numberLocale }, ...(token === undefined ? {} : { token }) });
  const me = async (token?: string): Promise<AuthMeResponse> =>
    authMeResponseSchema.parse((await send('GET', token === undefined ? {} : { token })).json());
  const storedLocale = (id: number) =>
    database.db.select({ value: users.numberLocale }).from(users).where(eq(users.id, id)).get()
      ?.value;

  async function loggedIn(username: string): Promise<string> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username, password: PASSWORD },
      headers: { host: HOST, origin: ORIGIN },
    });
    expect(response.statusCode).toBe(200);
    const match = new RegExp(`^${SESSION_COOKIE}=([^;]*)`).exec(
      String(response.headers['set-cookie']),
    );
    return match?.[1] ?? '';
  }

  describe('local mode', () => {
    it('starts at null (server default), sets a format on the real user row, and clears it', async () => {
      expect((await me()).user?.numberLocale).toBeNull();
      expect(storedLocale(FIRST_USER_ID)).toBeNull();

      const set = await patch('de-DE');
      expect(set.statusCode).toBe(200);
      expect(authMeResponseSchema.shape.user.parse(set.json())).toMatchObject({
        id: FIRST_USER_ID,
        numberLocale: 'de-DE',
      });
      expect(storedLocale(FIRST_USER_ID)).toBe('de-DE');
      expect((await me()).user?.numberLocale).toBe('de-DE');

      const cleared = await patch(null);
      expect(cleared.statusCode).toBe(200);
      expect(storedLocale(FIRST_USER_ID)).toBeNull();
      expect((await me()).user?.numberLocale).toBeNull();
      expect(logs.filter((line) => line.includes('Number format changed'))).toHaveLength(2);
    });

    it.each([
      ['an unknown format', { numberLocale: 'xx' }],
      ['the wrong case', { numberLocale: 'nb-no' }],
      ['a missing field', {}],
      ['an extra field', { numberLocale: 'nb-NO', username: 'root' }],
    ])('refuses %s with 400 and changes nothing', async (_name, payload) => {
      const response = await send('PATCH', { payload });
      expect(response.statusCode).toBe(400);
      expect(errorResponseSchema.parse(response.json()).error.code).toBe('VALIDATION_ERROR');
      expect(storedLocale(FIRST_USER_ID)).toBeNull();
    });

    it('names body.numberLocale in the validation error', async () => {
      const response = await patch('xx');
      const { error } = errorResponseSchema.parse(response.json());
      expect(error.details.map((detail) => detail.path)).toContain('body.numberLocale');
    });

    it.each([
      ['a foreign Origin', { origin: 'https://evil.example' }],
      ['another port', { origin: 'http://localhost:5555' }],
    ])('refuses a cross-origin request with %s (403)', async (_name, headers) => {
      const response = await send('PATCH', { payload: { numberLocale: 'de-DE' }, headers });
      expect(response.statusCode).toBe(403);
      expect(storedLocale(FIRST_USER_ID)).toBeNull();
    });

    it('takes JSON only', async () => {
      const response = await send('PATCH', {
        payload: '{"numberLocale":"de-DE"}',
        headers: { 'content-type': 'text/plain' },
      });
      expect(response.statusCode).toBe(415);
      expect(storedLocale(FIRST_USER_ID)).toBeNull();
    });
  });

  describe('login mode', () => {
    let memberId: number;

    beforeEach(async () => {
      setPasswordHash(database.db, FIRST_USER_ID, await hasher.hash(PASSWORD));
      memberId = createUser(database.db, 'ola');
      setPasswordHash(database.db, memberId, await hasher.hash(PASSWORD));
    });

    it('needs a session (401)', async () => {
      const response = await patch('de-DE');
      expect(response.statusCode).toBe(401);
      expect(storedLocale(FIRST_USER_ID)).toBeNull();
      expect(storedLocale(memberId)).toBeNull();
    });

    // Login mode also needs an Origin and checks Sec-Fetch-Site (auth/dashboard-auth.ts).
    it.each([
      ['a foreign Origin', { origin: 'https://evil.example' }],
      ['Sec-Fetch-Site: cross-site', { 'sec-fetch-site': 'cross-site' }],
      ['Sec-Fetch-Site: same-site', { 'sec-fetch-site': 'same-site' }],
    ])(
      'refuses a cross-origin request with %s even with a valid session (403)',
      async (_n, headers) => {
        const token = await loggedIn('ola');
        const response = await send('PATCH', {
          token,
          payload: { numberLocale: 'de-DE' },
          headers,
        });
        expect(response.statusCode).toBe(403);
        expect(storedLocale(memberId)).toBeNull();
      },
    );

    it('refuses a change without Origin even with a valid session (403)', async () => {
      const token = await loggedIn('ola');
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/v1/auth/me',
        payload: { numberLocale: 'de-DE' },
        headers: { host: HOST, cookie: `${SESSION_COOKIE}=${token}` },
      });
      expect(response.statusCode).toBe(403);
      expect(storedLocale(memberId)).toBeNull();
    });

    it("changes only the caller's own format", async () => {
      const member = await loggedIn('ola');
      const admin = await loggedIn('admin');

      const response = await patch('nb-NO', member);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        id: memberId,
        username: 'ola',
        numberLocale: 'nb-NO',
      });

      expect((await me(member)).user?.numberLocale).toBe('nb-NO');
      expect((await me(admin)).user?.numberLocale).toBeNull();
      expect(storedLocale(FIRST_USER_ID)).toBeNull();
    });

    it('returns the format in the login response', async () => {
      database.db.update(users).set({ numberLocale: 'de-DE' }).where(eq(users.id, memberId)).run();
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'ola', password: PASSWORD },
        headers: { host: HOST, origin: ORIGIN },
      });
      expect(response.json()).toMatchObject({ user: { numberLocale: 'de-DE' } });
    });
  });

  it('reads a stored value outside the list as null, so /auth/me never fails', async () => {
    // E.g. a locale a later version dropped, or a hand-edited database.
    database.sqlite
      .prepare('UPDATE users SET number_locale = ? WHERE id = ?')
      .run('xx', FIRST_USER_ID);
    const response = await send('GET');
    expect(response.statusCode).toBe(200);
    expect(authMeResponseSchema.parse(response.json()).user?.numberLocale).toBeNull();
  });
});
