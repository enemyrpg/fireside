import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrationsBefore, tempDir } from '../backup/testing.js';
import { checkMigration } from './migration-check.js';
import { MIGRATIONS_DIR, openDatabase } from './index.js';

// Migration 0034 only adds three empty tables for the Discord bot's posts:
// the routes, which accounts users let it post about, and the outbox. No
// existing table changes.

const TAG = '0034_discord_posts';
const TABLES = ['discord_routes', 'discord_account_posts', 'discord_outbox'];

describe('migration 0034 (Discord posts)', () => {
  let dir: string;
  let remove: () => void;

  beforeEach(() => {
    ({ dir, remove } = tempDir());
  });
  afterEach(() => {
    remove();
  });

  it('keeps every existing row and adds the three tables empty', () => {
    const file = join(dir, 'old.db');
    const old = openDatabase(file, { migrationsFolder: migrationsBefore(dir, TAG) });
    const at = '2026-12-01T12:00:00.000Z';
    old.sqlite.exec(`
      UPDATE users SET password_hash = '$argon2id$x', last_login_at = '${at}' WHERE id = 1;
      INSERT INTO users (id, username, password_hash, role, can_create_api_keys, created_at)
        VALUES (2, 'ola', '$argon2id$y', 'member', 0, '${at}');
      INSERT INTO account_ids (id, user_id, account_hash) VALUES (7, 2, 'hash-a');
    `);
    old.close();

    const report = checkMigration(file);
    expect(report.tables.filter((row) => !row.ok)).toEqual([]);
    expect(report.ownership.filter((check) => !check.ok)).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.tables.find((row) => row.table === 'account_ids')?.before?.rows).toBe(1);
    for (const table of TABLES) {
      expect(report.tables.find((row) => row.table === table)?.after?.rows).toBe(0);
    }
  });

  it('only creates tables and indexes', () => {
    const sql = readFileSync(join(MIGRATIONS_DIR, `${TAG}.sql`), 'utf8');
    const statements = sql
      .split('--> statement-breakpoint')
      .map((statement) => statement.replace(/^--.*$/gm, '').trim())
      .filter((statement) => statement !== '');
    for (const statement of statements) {
      expect(statement).toMatch(/^CREATE (UNIQUE )?(TABLE|INDEX) `discord_/);
    }
  });

  it('deletes consent and posts with their account or route, and posts once per event and route', () => {
    const migrated = openDatabase(join(dir, 'new.db'));
    try {
      const at = '2026-12-01T12:00:00.000Z';
      const post = (id: number, eventId: string, routeId: number) => `
        INSERT INTO discord_outbox (id, user_id, account_id, event_id, route_id, payload, status,
            next_attempt_at, created_at)
          VALUES (${String(id)}, 2, 7, '${eventId}', ${String(routeId)}, '{}', 'pending', '${at}', '${at}');`;
      migrated.sqlite.exec(`
        INSERT INTO users (id, username, role, can_create_api_keys, created_at)
          VALUES (2, 'ola', 'member', 0, '${at}');
        INSERT INTO account_ids (id, user_id, account_hash) VALUES (7, 2, 'hash-a');
        INSERT INTO discord_routes (id, channel_id, channel_name, type, min_value, enabled, created_at)
          VALUES (1, '10000000000000001', 'drops', 'valuable_drop', 1000000, 1, '${at}'),
                 (2, '10000000000000002', 'big-drops', 'valuable_drop', 5000000, 1, '${at}');
        INSERT INTO discord_account_posts (account_id, user_id, enabled, updated_at)
          VALUES (7, 2, 1, '${at}');
        ${post(1, 'event-a', 1)}
        ${post(2, 'event-a', 2)}
      `);
      expect(() => migrated.sqlite.exec(post(3, 'event-a', 1))).toThrow(/UNIQUE/);

      const count = (table: string) =>
        migrated.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();
      migrated.sqlite.exec('DELETE FROM discord_routes WHERE id = 2');
      expect(count('discord_outbox')).toEqual({ n: 1 });
      migrated.sqlite.exec('DELETE FROM account_ids WHERE id = 7');
      expect(count('discord_outbox')).toEqual({ n: 0 });
      expect(count('discord_account_posts')).toEqual({ n: 0 });
      expect(count('discord_routes')).toEqual({ n: 1 });
    } finally {
      migrated.close();
    }
  });
});
