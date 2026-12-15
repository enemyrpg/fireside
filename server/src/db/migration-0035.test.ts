import { DISCORD_ROUTE_TYPES } from '@fireside/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { migrationsBefore, tempDir } from '../backup/testing.js';
import { checkMigration } from './migration-check.js';
import { openDatabase } from './index.js';
import { discordRoutes } from './schema.js';

// Migration 0035 rebuilds `discord_routes` so `min_value` may be empty (only
// valuable drops have one). Every route stays, and so do the posts that point
// at them: foreign keys are off while it runs, so nothing cascades.

const TAG = '0035_discord_post_types';

describe('migration 0035 (Discord post types)', () => {
  let dir: string;
  let remove: () => void;

  beforeEach(() => {
    ({ dir, remove } = tempDir());
  });
  afterEach(() => {
    remove();
  });

  it('knows every route type (the schema spells them out for drizzle-kit)', () => {
    expect(discordRoutes.type.enumValues).toEqual([...DISCORD_ROUTE_TYPES]);
  });

  it('keeps every route and its posts, and lets other types go without a minimum value', () => {
    const file = join(dir, 'old.db');
    const old = openDatabase(file, { migrationsFolder: migrationsBefore(dir, TAG) });
    const at = '2026-12-01T12:00:00.000Z';
    old.sqlite.exec(`
      INSERT INTO account_ids (id, user_id, account_hash) VALUES (7, 1, 'hash-a');
      INSERT INTO discord_routes (id, channel_id, channel_name, type, min_value, enabled, created_at)
        VALUES (3, '10000000000000010', 'drops', 'valuable_drop', 1000000, 1, '${at}');
      INSERT INTO discord_outbox (user_id, account_id, event_id, route_id, payload, status, attempts, next_attempt_at, created_at)
        VALUES (1, 7, '01933c40-0000-7000-8000-000000000001', 3, '{}', 'pending', 0, '${at}', '${at}');
    `);
    old.close();

    const report = checkMigration(file);
    expect(report.tables.filter((row) => !row.ok)).toEqual([]);
    expect(report.ok).toBe(true);

    const migrated = openDatabase(file);
    expect(migrated.sqlite.prepare('SELECT id, min_value FROM discord_routes').all()).toEqual([
      { id: 3, min_value: 1_000_000 },
    ]);
    expect(migrated.sqlite.prepare('SELECT route_id FROM discord_outbox').all()).toEqual([
      { route_id: 3 },
    ]);
    migrated.sqlite.exec(`
      INSERT INTO discord_routes (channel_id, channel_name, type, min_value, enabled, created_at)
        VALUES ('10000000000000011', 'achievements', 'pet', NULL, 1, '${at}');
    `);
    // Deleting a route still takes its posts with it.
    migrated.sqlite.exec('DELETE FROM discord_routes WHERE id = 3');
    expect(migrated.sqlite.prepare('SELECT count(*) AS n FROM discord_outbox').get()).toEqual({
      n: 0,
    });
    migrated.close();
  });
});
