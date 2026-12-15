import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrationsBefore, tempDir } from '../backup/testing.js';
import { checkMigration } from './migration-check.js';
import { MIGRATIONS_DIR, openDatabase } from './index.js';

// Migration 0032 only adds two empty tables for the Discord bot: the links
// between Discord users and Fireside users, and the one-time link codes. No
// existing table changes.

const TAG = '0032_discord_links';

describe('migration 0032 (Discord links)', () => {
  let dir: string;
  let remove: () => void;

  beforeEach(() => {
    ({ dir, remove } = tempDir());
  });
  afterEach(() => {
    remove();
  });

  it('keeps every existing row and adds the two tables empty', () => {
    const file = join(dir, 'old.db');
    const old = openDatabase(file, { migrationsFolder: migrationsBefore(dir, TAG) });
    const at = '2026-12-01T12:00:00.000Z';
    old.sqlite.exec(`
      UPDATE users SET password_hash = '$argon2id$x', last_login_at = '${at}' WHERE id = 1;
      INSERT INTO users (id, username, password_hash, role, can_create_api_keys, created_at)
        VALUES (2, 'ola', '$argon2id$y', 'member', 0, '${at}');
    `);
    old.close();

    const report = checkMigration(file);
    expect(report.tables.filter((row) => !row.ok)).toEqual([]);
    expect(report.ownership.filter((check) => !check.ok)).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.tables.find((row) => row.table === 'users')?.before?.rows).toBe(2);
    for (const table of ['discord_links', 'discord_link_codes']) {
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
      expect(statement).toMatch(/^CREATE (UNIQUE )?(TABLE|INDEX) `discord_link/);
    }
  });

  it('deletes links and codes with their user, and keeps both sides unique', () => {
    const migrated = openDatabase(join(dir, 'new.db'));
    try {
      const at = '2026-12-01T12:00:00.000Z';
      migrated.sqlite.exec(`
        INSERT INTO users (id, username, role, can_create_api_keys, created_at)
          VALUES (2, 'ola', 'member', 0, '${at}');
        INSERT INTO discord_links (user_id, discord_user_id, linked_at) VALUES (2, '111', '${at}');
        INSERT INTO discord_link_codes (user_id, code_hash, created_at, expires_at)
          VALUES (2, 'hash', '${at}', '${at}');
      `);
      expect(() =>
        migrated.sqlite.exec(
          `INSERT INTO discord_links (user_id, discord_user_id, linked_at) VALUES (1, '111', '${at}')`,
        ),
      ).toThrow(/UNIQUE/);
      migrated.sqlite.exec('DELETE FROM users WHERE id = 2');
      expect(migrated.sqlite.prepare('SELECT COUNT(*) AS n FROM discord_links').get()).toEqual({
        n: 0,
      });
      expect(migrated.sqlite.prepare('SELECT COUNT(*) AS n FROM discord_link_codes').get()).toEqual(
        { n: 0 },
      );
    } finally {
      migrated.close();
    }
  });
});
