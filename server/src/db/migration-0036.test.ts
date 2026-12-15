import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { migrationsBefore, tempDir } from '../backup/testing.js';
import { checkMigration } from './migration-check.js';
import { openDatabase } from './index.js';

// Migration 0036 rebuilds `discord_outbox` so a post may have no user,
// account or event (the shared weekly summary), with a week instead. Every
// post stays, and a week's shared summary can only be added once per route.

const TAG = '0036_discord_weekly_summary';

describe('migration 0036 (Discord weekly summary)', () => {
  let dir: string;
  let remove: () => void;

  beforeEach(() => {
    ({ dir, remove } = tempDir());
  });
  afterEach(() => {
    remove();
  });

  it('keeps every post, and allows one shared summary per week and route', () => {
    const file = join(dir, 'old.db');
    const old = openDatabase(file, { migrationsFolder: migrationsBefore(dir, TAG) });
    const at = '2026-12-01T12:00:00.000Z';
    old.sqlite.exec(`
      INSERT INTO account_ids (id, user_id, account_hash) VALUES (7, 1, 'hash-a');
      INSERT INTO discord_routes (id, channel_id, channel_name, type, min_value, enabled, created_at)
        VALUES (3, '10000000000000010', 'drops', 'valuable_drop', 1000000, 1, '${at}');
      INSERT INTO discord_outbox (user_id, account_id, event_id, route_id, payload, status, attempts, next_attempt_at, created_at)
        VALUES (1, 7, '01933c40-0000-7000-8000-000000000001', 3, '{}', 'sent', 0, '${at}', '${at}');
    `);
    old.close();

    const report = checkMigration(file);
    expect(report.tables.filter((row) => !row.ok)).toEqual([]);
    expect(report.ok).toBe(true);

    const migrated = openDatabase(file);
    expect(
      migrated.sqlite.prepare('SELECT user_id, account_id, week, status FROM discord_outbox').all(),
    ).toEqual([{ user_id: 1, account_id: 7, week: null, status: 'sent' }]);
    const shared = `
      INSERT INTO discord_outbox (week, route_id, payload, status, next_attempt_at, created_at)
        VALUES ('2026-W50', 3, '{}', 'pending', '${at}', '${at}')`;
    migrated.sqlite.exec(shared);
    expect(() => migrated.sqlite.exec(shared)).toThrow(/UNIQUE/);
    // Another week is fine.
    migrated.sqlite.exec(shared.replace('2026-W50', '2026-W51'));
    // Deleting the user leaves the shared summaries alone.
    migrated.sqlite.exec('DELETE FROM discord_outbox WHERE user_id = 1');
    expect(migrated.sqlite.prepare('SELECT count(*) AS n FROM discord_outbox').get()).toEqual({
      n: 2,
    });
    migrated.close();
  });
});
