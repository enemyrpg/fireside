import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readTokenFile } from './token.js';

// Not a real token, only its shape: three dot-separated parts. Joined at run
// time, so secret scanners don't take the test for a leaked token.
const TOKEN = ['MTIzNDU2Nzg5MDEyMzQ1Njc4', 'GabcDE', 'a'.repeat(38)].join('.');

describe('readTokenFile', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'discord-token-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const write = (content: string, mode = 0o600) => {
    const file = join(dir, 'token');
    writeFileSync(file, content);
    chmodSync(file, mode);
    return file;
  };

  it('reads the token and ignores the newline after it', () => {
    expect(readTokenFile(write(`${TOKEN}\n`))).toEqual({ ok: true, token: TOKEN });
  });

  it('accepts a read-only file', () => {
    expect(readTokenFile(write(TOKEN, 0o400))).toEqual({ ok: true, token: TOKEN });
  });

  it('refuses a missing file', () => {
    expect(readTokenFile(join(dir, 'missing'))).toEqual({
      ok: false,
      problem: `${join(dir, 'missing')} does not exist`,
    });
  });

  it('refuses a folder', () => {
    const folder = join(dir, 'folder');
    mkdirSync(folder);
    expect(readTokenFile(folder)).toMatchObject({ ok: false, problem: `${folder} is not a file` });
  });

  it('refuses an empty file', () => {
    expect(readTokenFile(write(' \n'))).toMatchObject({ ok: false, problem: /is empty$/ });
  });

  it.each([0o644, 0o640, 0o604, 0o660])('refuses a file with mode %o', (mode) => {
    const result = readTokenFile(write(TOKEN, mode));
    expect(result).toMatchObject({ ok: false, problem: /can be read by other users.*chmod 600/ });
  });

  it('skips the mode check where files have no modes (Windows)', () => {
    expect(readTokenFile(write(TOKEN, 0o644), false)).toEqual({ ok: true, token: TOKEN });
  });

  it('refuses anything else than a token, without echoing it', () => {
    for (const content of [`DISCORD_TOKEN=${TOKEN}`, `${TOKEN} ${TOKEN}`, 'short']) {
      const result = readTokenFile(write(content));
      expect(result).toMatchObject({ ok: false, problem: /doesn't hold a bot token/ });
      expect(JSON.stringify(result)).not.toContain(TOKEN);
      expect(JSON.stringify(result)).not.toContain('short');
    }
  });
});
