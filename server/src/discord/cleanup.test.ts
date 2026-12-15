import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { discordLinkCodes, discordOutbox } from '../db/schema.js';
import { testDatabase } from '../test-utils.js';
import { FIRST_USER_ID } from '../users/users.js';
import {
  cleanUpOutbox,
  DISCORD_CLEANUP_INTERVAL_MS,
  KEEP_FINISHED_MS,
  startDiscordCleanupJob,
} from './cleanup.js';
import { createRoute } from './posts/routes.js';

// Old Discord data goes whether or not the bot is on (docs/data-collected.md#discord).

const NOW = new Date('2026-12-15T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

function setup() {
  const database = testDatabase();
  const db = database.db;
  const route = createRoute(
    db,
    {
      channelId: '10000000000000010',
      channelName: 'drops',
      type: 'valuable_drop',
      minValue: 1_000_000,
      enabled: true,
    },
    { actorUserId: null, now: NOW },
  );
  const post = (
    status: 'pending' | 'sent' | 'skipped',
    createdAt: string,
    finishedAt: string | null,
  ) =>
    db
      .insert(discordOutbox)
      .values({
        routeId: route.id,
        payload: '{}',
        status,
        nextAttemptAt: createdAt,
        createdAt,
        finishedAt,
      })
      .returning({ id: discordOutbox.id })
      .get().id;
  const ids = () =>
    db
      .select({ id: discordOutbox.id })
      .from(discordOutbox)
      .all()
      .map((row) => row.id);
  return { database, db, post, ids };
}

describe('the Discord cleanup', () => {
  it('deletes finished posts 30 days after they finished, and posts never sent 30 days after they were made', () => {
    const { db, post, ids } = setup();
    const keptSent = post('sent', ago(KEEP_FINISHED_MS + 60_000), ago(KEEP_FINISHED_MS));
    post('sent', ago(KEEP_FINISHED_MS + 60_000), ago(KEEP_FINISHED_MS + 1));
    post('skipped', ago(KEEP_FINISHED_MS + 1), ago(KEEP_FINISHED_MS + 1));
    // Waiting while the bot was off.
    const keptPending = post('pending', ago(KEEP_FINISHED_MS), null);
    post('pending', ago(KEEP_FINISHED_MS + 1), null);

    expect(cleanUpOutbox(db, NOW)).toBe(3);
    expect(ids()).toEqual([keptSent, keptPending]);
  });

  describe('as a job', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('runs at once and then every hour, and deletes expired link codes', () => {
      const { db, post, ids } = setup();
      db.insert(discordLinkCodes)
        .values({
          userId: FIRST_USER_ID,
          codeHash: 'a'.repeat(64),
          createdAt: ago(10 * 60_000),
          expiresAt: NOW.toISOString(),
        })
        .run();
      let now = NOW;
      const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      const job = startDiscordCleanupJob({ db, log, now: () => now });
      expect(db.select().from(discordLinkCodes).all()).toEqual([]);

      const later = post('pending', NOW.toISOString(), null);
      now = new Date(NOW.getTime() + KEEP_FINISHED_MS + 1);
      expect(ids()).toEqual([later]);
      vi.advanceTimersByTime(DISCORD_CLEANUP_INTERVAL_MS);
      expect(ids()).toEqual([]);

      job.stop();
      post('pending', NOW.toISOString(), null);
      vi.advanceTimersByTime(DISCORD_CLEANUP_INTERVAL_MS);
      expect(ids()).toHaveLength(1);
      expect(log.error).not.toHaveBeenCalled();
    });
  });
});
