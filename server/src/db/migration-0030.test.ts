import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempDir } from '../backup/testing.js';
import { SESSIONS_VERSION } from '../projections/sessions.js';
import { eventFactory, sessionIdOf, TEST_NOW } from '../projections/testing.js';
import { checkMigration } from './migration-check.js';
import { MIGRATIONS_TABLE, openDatabase } from './index.js';
import { projectedOldDatabase } from './testing.js';

// Migration 0030 adds the columns for sessions without heartbeats
// (`session.summary`, contract 1.44.0) and `events_account_received_idx`.
// `last_event_at` is NOT NULL without a default, so `sessions` is rebuilt
// (foreign keys stay off during migrations, so the rows that reference it
// stay). Existing rows get `last_event_at` from the last heartbeat, else the
// end, else the start. The sessions projection's version bump then
// recomputes every row at startup.

const TAG = '0030_session_summaries';
const LEGACY = sessionIdOf(1);
const NO_HEARTBEATS = sessionIdOf(2);
const OPEN = sessionIdOf(3);

describe('migration 0030 (session summaries)', () => {
  let dir: string;
  let remove: () => void;

  beforeEach(() => {
    ({ dir, remove } = tempDir());
  });
  afterEach(() => {
    remove();
  });

  /** A database at 0029, as the previous version left it. */
  function oldDatabase(file: string): void {
    const f = eventFactory();
    const noHeartbeats = { sessionId: NO_HEARTBEATS };
    const open = { sessionId: OPEN };
    const events = [
      // A legacy session: heartbeats, AFK and an end.
      f.sessionStart('19:00'),
      f.heartbeat('19:01'),
      f.heartbeat('19:02', { payload: { idle: true } }),
      f.heartbeat('19:03', { payload: { idle: true } }),
      f.afk('19:02', '19:04'),
      f.sessionEnd('19:05'),
      // A session without heartbeats that ended.
      f.sessionStart('20:00', noHeartbeats),
      f.afk('20:10', '20:20', noHeartbeats),
      f.sessionEnd('20:30', noHeartbeats),
      // A session without heartbeats that is still open (the old rules timed it out at its start).
      f.sessionStart('2026-11-09T11:00:00.000Z', open),
    ];
    const database = projectedOldDatabase(dir, file, TAG, events);
    // Back to the old rules: a session without heartbeats timed out at its start.
    database.sqlite.exec(`
      UPDATE sessions SET ended_at = started_at, end_reason = 'timeout', duration_seconds = 0,
        afk_seconds = 0, active_seconds = 0 WHERE id = '${OPEN}';
      INSERT INTO session_summaries (session_id, xp_gained_total, xp_gained_by_skill,
        loot_ge_value, loot_count, kc_gained_by_boss) VALUES ('${OPEN}', 0, '{}', 0, 0, '{}');
      UPDATE projection_versions SET version = 2 WHERE name = 'sessions';
    `);
    database.close();
  }

  /** Row counts, read without migrating. */
  function counts(file: string) {
    const sqlite = new BetterSqlite3(file, { readonly: true });
    try {
      const count = (table: string) =>
        sqlite.prepare(`SELECT count(*) FROM ${table}`).pluck().get();
      return {
        sessions: count('sessions'),
        heartbeats: count('session_heartbeats'),
        afkPeriods: count('session_afk_periods'),
        summaries: count('session_summaries'),
        estimates: count('session_afk_estimates'),
      };
    } finally {
      sqlite.close();
    }
  }

  it('fills last_event_at for every old row, also without heartbeats', () => {
    const file = join(dir, 'old.db');
    oldDatabase(file);
    const before = counts(file);
    expect(before).toEqual({
      sessions: 3,
      heartbeats: 3,
      afkPeriods: 2,
      summaries: 3,
      estimates: 0,
    });

    // Migrations only (no recompute): the values the migration itself writes.
    const migrated = openDatabase(file);
    try {
      expect(
        migrated.sqlite
          .prepare(
            'SELECT id, last_heartbeat_at, last_event_at, start_received, has_heartbeats, ' +
              'has_summary, recovered, world_types FROM sessions ORDER BY id',
          )
          .all(),
      ).toEqual([
        {
          id: LEGACY,
          last_heartbeat_at: '2026-11-08T19:03:00.000Z',
          last_event_at: '2026-11-08T19:03:00.000Z',
          start_received: 0,
          has_heartbeats: 0,
          has_summary: 0,
          recovered: 0,
          world_types: null,
        },
        {
          id: NO_HEARTBEATS,
          last_heartbeat_at: '2026-11-08T20:00:00.000Z',
          last_event_at: '2026-11-08T20:00:00.000Z',
          start_received: 0,
          has_heartbeats: 0,
          has_summary: 0,
          recovered: 0,
          world_types: null,
        },
        {
          id: OPEN,
          last_heartbeat_at: '2026-11-09T11:00:00.000Z',
          last_event_at: '2026-11-09T11:00:00.000Z',
          start_received: 0,
          has_heartbeats: 0,
          has_summary: 0,
          recovered: 0,
          world_types: null,
        },
      ]);
      // Every row that references a session is still there.
      expect(migrated.sqlite.pragma('foreign_key_check')).toEqual([]);
    } finally {
      migrated.close();
    }
    expect(counts(file)).toEqual(before);
  });

  it('passes check-migration and recomputes the sessions with the new rules', () => {
    const file = join(dir, 'old.db');
    oldDatabase(file);

    const report = checkMigration(file, { now: () => TEST_NOW });
    expect(report.tables.filter((row) => !row.ok)).toEqual([]);
    expect(report.rebuild.filter((check) => !check.ok)).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.tables.find((row) => row.table === 'sessions')).toMatchObject({
      recomputed: true,
    });
    // Raw data is compared as always.
    expect(report.tables.find((row) => row.table === 'events')?.ok).toBe(true);

    const migrated = openDatabase(file, { migrate: false });
    try {
      expect(
        migrated.sqlite
          .prepare(
            'SELECT id, ended_at, end_reason, last_event_at, start_received, has_heartbeats, ' +
              'world_types FROM sessions ORDER BY id',
          )
          .all(),
      ).toEqual([
        {
          id: LEGACY,
          ended_at: '2026-11-08T19:05:00.000Z',
          end_reason: 'logout',
          last_event_at: '2026-11-08T19:05:00.000Z',
          start_received: 1,
          has_heartbeats: 1,
          world_types: '["MEMBERS"]',
        },
        {
          id: NO_HEARTBEATS,
          ended_at: '2026-11-08T20:30:00.000Z',
          end_reason: 'logout',
          last_event_at: '2026-11-08T20:30:00.000Z',
          start_received: 1,
          has_heartbeats: 0,
          world_types: null,
        },
        // Open again: without heartbeats, only closed after 24 hours.
        {
          id: OPEN,
          ended_at: null,
          end_reason: null,
          last_event_at: '2026-11-09T11:00:00.000Z',
          start_received: 1,
          has_heartbeats: 0,
          world_types: null,
        },
      ]);
      expect(
        migrated.sqlite
          .prepare('SELECT version FROM projection_versions WHERE name = ?')
          .pluck()
          .get('sessions'),
      ).toBe(SESSIONS_VERSION);
      const indexes = (migrated.sqlite.pragma('index_list(events)') as { name: string }[]).map(
        (index) => index.name,
      );
      expect(indexes).toContain('events_account_received_idx');
      expect(migrated.sqlite.pragma('foreign_key_check')).toEqual([]);
      expect(
        migrated.sqlite.prepare(`SELECT count(*) FROM "${MIGRATIONS_TABLE}"`).pluck().get(),
      ).toBeGreaterThan(29);
    } finally {
      migrated.close();
    }
  });
});
