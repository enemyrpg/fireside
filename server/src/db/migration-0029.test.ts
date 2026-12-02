import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrationsBefore, tempDir } from '../backup/testing.js';
import {
  checkMigration,
  COLUMNS_ADDED_BY_NUMBER_LOCALE_MIGRATION,
  COLUMNS_ADDED_BY_TWO_FACTOR_MIGRATION,
  mergeIgnoredColumns,
} from './migration-check.js';
import { MIGRATIONS_DIR, openDatabase } from './index.js';

// Migration 0029 adds one nullable column, `users.number_locale` (the user's
// own number format; NULL follows `LOCALE`). It must be a plain ADD COLUMN:
// other tables reference `users`, so a table rebuild is not acceptable. Every
// existing row stays as it was, with the column NULL.

const NUMBER_LOCALE_CHECK = 'users: number_locale empty after 0029';
const TAG = '0029_number_locale';

describe('migration 0029 (number locale)', () => {
  let dir: string;
  let remove: () => void;

  beforeEach(() => {
    ({ dir, remove } = tempDir());
  });
  afterEach(() => {
    remove();
  });

  it('keeps every user and session, and leaves number_locale NULL', () => {
    const file = join(dir, 'old.db');
    const old = openDatabase(file, { migrationsFolder: migrationsBefore(dir, TAG) });
    const at = '2026-12-01T12:00:00.000Z';
    old.sqlite.exec(`
      UPDATE users SET password_hash = '$argon2id$x', last_login_at = '${at}',
        totp_enabled_at = '${at}' WHERE id = 1;
      INSERT INTO users (id, username, password_hash, role, can_create_api_keys, created_at, disabled_at)
        VALUES (2, 'ola', '$argon2id$y', 'member', 0, '${at}', '${at}');
      INSERT INTO user_sessions (id, user_id, created_at, last_seen_at, expires_at, user_agent)
        VALUES ('abc', 1, '${at}', '${at}', '2026-12-31T12:00:00.000Z', 'Firefox');
    `);
    old.close();

    const report = checkMigration(file);
    expect(report.tables.filter((row) => !row.ok)).toEqual([]);
    expect(report.ownership.filter((check) => !check.ok)).toEqual([]);
    expect(report.ownership.map((check) => check.name)).toContain(NUMBER_LOCALE_CHECK);
    // A 0028 database already has the 2FA columns: they are compared, not skipped.
    expect(report.ownership.map((check) => check.name)).not.toContain(
      'users: 2FA columns empty after 0024',
    );
    expect(report.ok).toBe(true);
    expect(report.tables.find((row) => row.table === 'users')?.before?.rows).toBe(2);

    const migrated = openDatabase(file);
    try {
      expect(
        migrated.sqlite.prepare('SELECT id, number_locale FROM users ORDER BY id').all(),
      ).toEqual([
        { id: 1, number_locale: null },
        { id: 2, number_locale: null },
      ]);
    } finally {
      migrated.close();
    }
  });

  it('is a plain ADD COLUMN, never a rebuild of users', () => {
    const sql = readFileSync(join(MIGRATIONS_DIR, `${TAG}.sql`), 'utf8');
    const statements = sql
      .split('--> statement-breakpoint')
      .map((statement) => statement.trim())
      .filter((statement) => statement !== '');
    expect(statements).toEqual(['ALTER TABLE `users` ADD `number_locale` text;']);

    const migrated = openDatabase(join(dir, 'new.db'));
    try {
      const columns = migrated.sqlite.pragma('table_info(users)') as { name: string }[];
      expect(columns.at(-1)?.name).toBe('number_locale');
      expect(migrated.sqlite.pragma('foreign_key_check')).toEqual([]);
    } finally {
      migrated.close();
    }
  });

  it('compares number_locale like any other column for a database already at 0029', () => {
    const file = join(dir, 'new.db');
    const migrated = openDatabase(file);
    migrated.sqlite.exec("UPDATE users SET number_locale = 'nb-NO'");
    migrated.close();
    const report = checkMigration(file);
    expect(report.ok).toBe(true);
    expect(report.ownership.map((check) => check.name)).not.toContain(NUMBER_LOCALE_CHECK);
  });

  it('still passes for a database from before 0024, with both sets of users columns skipped', () => {
    const file = join(dir, 'old.db');
    const old = openDatabase(file, {
      migrationsFolder: migrationsBefore(dir, '0024_two_factor'),
    });
    const at = '2026-11-19T12:00:00.000Z';
    old.sqlite.exec(`
      UPDATE users SET password_hash = '$argon2id$x', last_login_at = '${at}' WHERE id = 1;
      INSERT INTO users (id, username, password_hash, role, can_create_api_keys, created_at)
        VALUES (2, 'ola', '$argon2id$y', 'member', 1, '${at}');
    `);
    old.close();

    const report = checkMigration(file);
    expect(report.tables.filter((row) => !row.ok)).toEqual([]);
    expect(report.ownership.filter((check) => !check.ok)).toEqual([]);
    expect(report.ownership.map((check) => check.name)).toEqual(
      expect.arrayContaining(['users: 2FA columns empty after 0024', NUMBER_LOCALE_CHECK]),
    );
    expect(report.ok).toBe(true);
  });
});

describe('mergeIgnoredColumns', () => {
  it('joins the columns of each table, so one users entry never replaces another', () => {
    expect(
      mergeIgnoredColumns([
        COLUMNS_ADDED_BY_TWO_FACTOR_MIGRATION,
        COLUMNS_ADDED_BY_NUMBER_LOCALE_MIGRATION,
      ]).users,
    ).toEqual([...(COLUMNS_ADDED_BY_TWO_FACTOR_MIGRATION.users ?? []), 'number_locale']);
  });

  it('keeps tables that only one list names, and drops duplicates', () => {
    expect(
      mergeIgnoredColumns([{ events: ['user_id'], users: ['a'] }, { users: ['a', 'b'] }, {}]),
    ).toEqual({ events: ['user_id'], users: ['a', 'b'] });
  });
});
