import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrationsBefore, tempDir } from '../backup/testing.js';
import { checkMigration } from './migration-check.js';
import { MIGRATIONS_DIR, openDatabase } from './index.js';

// Migration 0033 adds columns for invites made by the Discord bot to
// `invites`: `via` (existing rows become `dashboard`), and the Discord user
// and names (empty). `discord_links` gets the names too (empty until the next
// command). No row changes otherwise.

const TAG = '0033_discord_join';

describe('migration 0033 (Discord join)', () => {
  let dir: string;
  let remove: () => void;

  beforeEach(() => {
    ({ dir, remove } = tempDir());
  });
  afterEach(() => {
    remove();
  });

  it('keeps every invite, as made in the dashboard, without a Discord user', () => {
    const file = join(dir, 'old.db');
    const old = openDatabase(file, { migrationsFolder: migrationsBefore(dir, TAG) });
    const at = '2026-12-01T12:00:00.000Z';
    old.sqlite.exec(`
      UPDATE users SET password_hash = '$argon2id$x' WHERE id = 1;
      INSERT INTO invites (id, type, token_hash, label, created_by, created_at, expires_at, role, can_create_api_keys)
        VALUES ('AAAAAAAA', 'invite', 'h1', 'For Ola', 1, '${at}', '2026-12-08T12:00:00.000Z', 'member', 1);
      INSERT INTO invites (id, type, token_hash, created_by, created_at, expires_at, target_user_id)
        VALUES ('BBBBBBBB', 'password_reset', 'h2', 1, '${at}', '2026-12-02T12:00:00.000Z', 1);
      INSERT INTO discord_links (user_id, discord_user_id, linked_at)
        VALUES (1, '${'3'.repeat(18)}', '${at}');
    `);
    old.close();

    const report = checkMigration(file);
    expect(report.tables.filter((row) => !row.ok)).toEqual([]);
    expect(report.ok).toBe(true);

    const migrated = openDatabase(file);
    try {
      expect(
        migrated.sqlite
          .prepare('SELECT id, via, discord_user_id AS discordUserId FROM invites ORDER BY id')
          .all(),
      ).toEqual([
        { id: 'AAAAAAAA', via: 'dashboard', discordUserId: null },
        { id: 'BBBBBBBB', via: 'dashboard', discordUserId: null },
      ]);
      expect(
        migrated.sqlite
          .prepare(
            'SELECT user_id AS userId, discord_username AS username, discord_display_name AS displayName FROM discord_links',
          )
          .all(),
      ).toEqual([{ userId: 1, username: null, displayName: null }]);
    } finally {
      migrated.close();
    }
  });

  it('only adds columns to invites and discord_links', () => {
    const sql = readFileSync(join(MIGRATIONS_DIR, `${TAG}.sql`), 'utf8');
    const statements = sql
      .split('--> statement-breakpoint')
      .map((statement) => statement.replace(/^--.*$/gm, '').trim())
      .filter((statement) => statement !== '');
    expect(statements).toHaveLength(6);
    for (const statement of statements) {
      expect(statement).toMatch(
        /^ALTER TABLE `(invites|discord_links)` ADD `\w+` text( DEFAULT 'dashboard' NOT NULL)?;?$/,
      );
    }
  });
});
