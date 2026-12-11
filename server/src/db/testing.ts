import type { Event } from '@fireside/shared';
import { join } from 'node:path';
import { expect } from 'vitest';
import { createApiKey, ownKey } from '../auth/api-keys.js';
import { migrationsBefore } from '../backup/testing.js';
import { storeEvents } from '../ingest/store.js';
import { PROJECTIONS, projectEvents } from '../projections/index.js';
import { TEST_NOW } from '../projections/testing.js';
import { FIRST_USER_ID } from '../users/users.js';
import { MIGRATIONS_TABLE, openDatabase, type Database } from './index.js';

// Test helpers for migrations. Not part of the build (see tsconfig.build.json).

/**
 * A database at the schema before migration `tag`, holding `events` and what
 * today's projections make of them. The projections run in a database at
 * the current schema (today's code never writes to an older one), and every
 * row is then copied into the old schema's columns. Tables a later migration
 * dropped stay empty. Returns the open old database; the caller closes it,
 * usually after turning it back into what the old version wrote.
 */
export function projectedOldDatabase(
  dir: string,
  file: string,
  tag: string,
  events: readonly Event[],
): Database {
  const current = join(dir, `current-for-${tag}.db`);
  const latest = openDatabase(current);
  const apiKeyId = createApiKey(latest.db, ownKey(FIRST_USER_ID), 'Test', TEST_NOW).id;
  const { storedIds } = storeEvents(
    latest.db,
    events.map((event, index) => ({ index, event, raw: { ...event } })),
    { userId: FIRST_USER_ID, apiKeyId, receivedAt: TEST_NOW.toISOString() },
  );
  const { failed } = projectEvents(latest.db, storedIds, {
    projections: PROJECTIONS,
    now: () => TEST_NOW,
  });
  expect(failed).toEqual([]);
  latest.close();

  const old = openDatabase(file, { migrationsFolder: migrationsBefore(dir, tag) });
  old.sqlite.pragma('foreign_keys = OFF');
  old.sqlite.exec(`ATTACH '${current}' AS current`);
  const names = (schema: string) =>
    old.sqlite
      .prepare(
        `SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' ` +
          `AND name NOT LIKE 'sqlite_%' AND name <> '${MIGRATIONS_TABLE}'`,
      )
      .pluck()
      .all() as string[];
  const inCurrent = new Set(names('current'));
  for (const table of names('main').filter((name) => inCurrent.has(name))) {
    const columns = (old.sqlite.pragma(`main.table_info(${table})`) as { name: string }[])
      .map((column) => `"${column.name}"`)
      .join(', ');
    old.sqlite.exec(`
      DELETE FROM main."${table}";
      INSERT INTO main."${table}" (${columns}) SELECT ${columns} FROM current."${table}";
    `);
  }
  old.sqlite.exec('DETACH current');
  old.sqlite.pragma('foreign_keys = ON');
  return old;
}
