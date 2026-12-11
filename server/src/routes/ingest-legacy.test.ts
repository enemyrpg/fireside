import { rebuildResponseSchema, type Event } from '@fireside/shared';
import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createApiKey } from '../auth/api-keys.js';
import { EXIT_OK, runCli } from '../cli/run.js';
import type { Database } from '../db/index.js';
import { bankSnapshots, events as eventsTable, sessions } from '../db/schema.js';
import { failedEvents } from '../projections/index.js';
import {
  emptyRun,
  eventFactory,
  sessionIdOf,
  storeOnly,
  TEST_NOW,
} from '../projections/testing.js';
import { testConfig, testDatabase, UNUSED_BACKUPS, TEST_OWNER } from '../test-utils.js';

// Contract 1.44.0 deprecates `session.heartbeat` and makes `session.start.world`
// and the carried items in `bank.snapshot` optional. Plugins built for 1.43.0
// keep sending the old shapes, and stored events are parsed again on every
// rebuild, so both must keep working (docs/decisions/0007-contract-package.md).

const S1 = sessionIdOf(1);
const S2 = sessionIdOf(2);

let open: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(open.map((app) => app.close()));
  open = [];
});

function setup(database: Database = testDatabase()) {
  const { key } = createApiKey(database.db, TEST_OWNER, 'Gaming PC');
  const app = buildApp({
    db: database,
    config: testConfig(),
    ingest: { now: () => TEST_NOW, rateLimit: { max: 100_000, timeWindowMs: 60_000 } },
    dashboard: { admin: { now: () => TEST_NOW } },
  });
  open.push(app);
  return { app, database, key };
}

async function ingest(h: ReturnType<typeof setup>, events: readonly Event[]) {
  const response = await h.app.inject({
    method: 'POST',
    url: '/api/v1/ingest',
    headers: { authorization: `Bearer ${h.key}` },
    payload: { events },
  });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toMatchObject({ rejected: [] });
}

/** Runs `pnpm cli <command>` and returns its exit code and output. */
async function cli(database: Database, command: 'rebuild' | 'reprocess') {
  const out: string[] = [];
  const code = await runCli([command], {
    openDb: () => database.db,
    out: (line) => out.push(line),
    err: (line) => out.push(line),
    now: () => TEST_NOW,
    backups: UNUSED_BACKUPS,
  });
  return { code, out: out.join('\n') };
}

/** What a 1.43.0 plugin sends: start with world, heartbeats, carried items in the bank. */
function legacyEvents(): Event[] {
  const f = eventFactory();
  return [
    f.sessionStart('19:00', { sessionId: S1 }),
    f.heartbeat('19:01', { sessionId: S1, payload: { world: 420 } }),
    f.heartbeat('19:02', { sessionId: S1, payload: { world: 420, idle: true } }),
    f.afk('19:02', '19:06', { sessionId: S1 }),
    f.fromFixture('bank-snapshot.json', '19:08', { sessionId: S1 }),
    f.sessionEnd('19:10', { sessionId: S1, reason: 'logout' }),
    // A session whose start was lost: the world comes from the heartbeat.
    f.heartbeat('20:01', { sessionId: S2, payload: { world: 301 } }),
    f.sessionEnd('20:05', { sessionId: S2, reason: 'hop' }),
  ];
}

function sessionRows(database: Database) {
  return database.db
    .select({ id: sessions.id, world: sessions.world, endReason: sessions.endReason })
    .from(sessions)
    .orderBy(asc(sessions.startedAt))
    .all();
}

describe('events from plugins built for contract 1.43.0', () => {
  it('are accepted at ingest, session.heartbeat included', async () => {
    const h = setup();
    await ingest(h, legacyEvents());
    expect(failedEvents(h.database.db)).toEqual([]);
    expect(sessionRows(h.database)).toEqual([
      { id: S1, world: 420, endReason: 'logout' },
      { id: S2, world: 301, endReason: 'hop' },
    ]);
  });

  it('still validate when stored ones are rebuilt (API and CLI)', async () => {
    // Stored exactly as ingest stores them, without projecting.
    const run = emptyRun();
    const events = legacyEvents();
    storeOnly(run, events);
    const h = setup(run.database);

    const response = await h.app.inject({ method: 'POST', url: '/api/v1/admin/rebuild' });
    expect(response.statusCode).toBe(200);
    expect(rebuildResponseSchema.parse(response.json())).toMatchObject({
      processed: events.length,
      failed: 0,
    });
    expect(failedEvents(h.database.db)).toEqual([]);
    const rows = sessionRows(h.database);
    expect(rows).toEqual([
      { id: S1, world: 420, endReason: 'logout' },
      { id: S2, world: 301, endReason: 'hop' },
    ]);

    const rebuilt = await cli(h.database, 'rebuild');
    expect(rebuilt.code, rebuilt.out).toBe(EXIT_OK);
    expect(failedEvents(h.database.db)).toEqual([]);
    expect(sessionRows(h.database)).toEqual(rows);
  });
});

describe('events new in contract 1.44.0', () => {
  it('are accepted and stored unchanged', async () => {
    const f = eventFactory();
    const sent = [
      f.fromFixture('session-start-without-world.json', '19:00', {
        sessionId: S1,
        payload: { worldTypes: ['MEMBERS', 'FUTURE_MODE'] },
      }),
      f.fromFixture('session-summary.json', '19:30', {
        sessionId: S1,
        payload: {
          startedAt: '2026-11-08T19:00:00.000Z',
          endedAt: '2026-11-08T19:30:00.000Z',
          activeSeconds: 1500,
          afkSeconds: 300,
          recovered: false,
        },
      }),
      f.sessionEnd('19:30', { sessionId: S1, reason: 'plugin_stopped' }),
      f.fromFixture('session-summary-recovered.json', '20:00', { sessionId: S2 }),
      f.sessionEnd('20:00', { sessionId: S2, reason: 'crashed' }),
    ];
    const h = setup();
    await ingest(h, sent);

    const stored = h.database.db
      .select({
        eventId: eventsTable.eventId,
        type: eventsTable.type,
        payload: eventsTable.payload,
      })
      .from(eventsTable)
      .all();
    expect(stored).toHaveLength(sent.length);
    for (const event of sent) {
      const row = stored.find((r) => r.eventId === event.eventId);
      expect(row?.type).toBe(event.type);
      expect(JSON.parse(row?.payload ?? 'null')).toEqual(event.payload);
    }
  });

  it('projects a bank snapshot without carried items, leaving them unknown', async () => {
    const f = eventFactory();
    const bank = f.fromFixture('bank-snapshot-without-carried-items.json', '19:08');
    const h = setup();
    await ingest(h, [bank]);

    const row = h.database.db
      .select({ payload: eventsTable.payload })
      .from(eventsTable)
      .where(eq(eventsTable.eventId, bank.eventId))
      .get();
    const payload = JSON.parse(row?.payload ?? '{}') as Record<string, unknown>;
    expect(payload).not.toHaveProperty('inventory');
    expect(payload).not.toHaveProperty('equipment');

    const expectProjected = () => {
      expect(failedEvents(h.database.db)).toEqual([]);
      expect(
        h.database.db
          .select({
            inventoryGe: bankSnapshots.inventoryGe,
            equipmentGe: bankSnapshots.equipmentGe,
            inventoryCash: bankSnapshots.inventoryCash,
          })
          .from(bankSnapshots)
          .all(),
      ).toEqual([{ inventoryGe: null, equipmentGe: null, inventoryCash: null }]);
    };
    expectProjected();
    const rebuilt = await cli(h.database, 'rebuild');
    expect(rebuilt.code).toBe(EXIT_OK);
    expectProjected();
  });

  it('projects a bank snapshot without carried items that an older server failed', async () => {
    const f = eventFactory();
    const bank = f.fromFixture('bank-snapshot-without-carried-items.json', '19:08');
    const run = emptyRun();
    storeOnly(run, [bank]);
    // As left by a server that could not store "not sent" yet.
    run.database.db
      .update(eventsTable)
      .set({
        projectionError: 'bank: carried items not sent: not projected by this server version',
      })
      .where(eq(eventsTable.eventId, bank.eventId))
      .run();
    const h = setup(run.database);
    expect(failedEvents(h.database.db)).toHaveLength(1);
    const retried = await cli(h.database, 'reprocess');
    expect(retried.code).toBe(EXIT_OK);
    expect(failedEvents(h.database.db)).toEqual([]);
    expect(h.database.db.select().from(bankSnapshots).all()).toHaveLength(1);
  });
});
