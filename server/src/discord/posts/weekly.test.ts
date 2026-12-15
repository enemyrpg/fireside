import { BRANDING } from '@fireside/shared';
import { eq } from 'drizzle-orm';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { createApiKey, ownKey } from '../../auth/api-keys.js';
import { accountIds, discordOutbox, users } from '../../db/schema.js';
import {
  emptyRun,
  eventFactory,
  ingestBatch,
  ownedBy,
  sessionIdOf,
} from '../../projections/testing.js';
import { createUser, FIRST_USER_ID } from '../../users/users.js';
import type { ChannelPost, DiscordClient } from '../client.js';
import { BANNER_HEIGHT, BANNER_WIDTH } from './banner.js';
import { updateDiscordSettings } from '../settings.js';
import { setAccountPosts } from './consent.js';
import { dayRange, formatHours, weekChange, weeklySharedPost } from './message.js';
import { createRoute } from './routes.js';
import { createPostSender } from './sender.js';
import {
  queueWeeklySummaries,
  weeklyDue,
  weeklyStatus,
  type WeeklySharedPayload,
} from './weekly.js';

// The shared weekly summary (docs/discord.md): last week's total for every
// account with posts on, on Mondays from noon, only with enough players.

const UTC = 'UTC';
// 2026-W50 is Monday 7 – Sunday 13 December; its summary is due Monday 14 at noon.
const IN_WEEK = '2026-12-09T18:00:00.000Z';
const DUE = new Date('2026-12-14T12:00:00.000Z');
const admin = { actorUserId: FIRST_USER_ID, now: DUE };

describe('when the weekly summary is due', () => {
  it('is last week from Monday noon until Wednesday noon, in TZ', () => {
    const at = (time: string) => weeklyDue(Date.parse(time), 'Europe/Oslo')?.week ?? null;
    // Oslo is UTC+1 in December.
    expect(at('2026-12-14T10:59:59.000Z')).toBeNull();
    expect(at('2026-12-14T11:00:00.000Z')).toBe('2026-W50');
    expect(at('2026-12-16T10:59:59.000Z')).toBe('2026-W50');
    expect(at('2026-12-16T11:00:00.000Z')).toBeNull();
    expect(at('2026-12-20T11:00:00.000Z')).toBeNull();
    // The first week of a year.
    expect(at('2027-01-04T12:00:00.000Z')).toBe('2026-W53');
  });
});

/** Three users with one account each (user 1 with two), all with loot in 2026-W50. */
function setup({ thirdConsents = true }: { thirdConsents?: boolean } = {}) {
  const run = emptyRun();
  const db = run.database.db;
  const third = createUser(db, 'third');
  const keys = new Map(run.apiKeyIds);
  keys.set(third, createApiKey(db, ownKey(third), 'Test 3').id);
  const withThird = { ...run, apiKeyIds: keys };
  const f = eventFactory();
  // Each account plays its own session: a session belongs to one user.
  const loot = (userId: number, hash: string, coins: number) =>
    ownedBy(userId, [
      f.loot(IN_WEEK, { accountHash: hash, sessionId: sessionIdOf(Number(hash)), geValue: coins }),
    ]);
  ingestBatch(withThird, [
    ...loot(FIRST_USER_ID, '1001', 2_000_000),
    ...loot(FIRST_USER_ID, '1002', 500),
    ...loot(2, '2001', 300),
    ...loot(third, '3001', 100),
  ]);
  const accounts = db.select().from(accountIds).orderBy(accountIds.id).all();
  accounts.slice(0, thirdConsents ? 4 : 3).forEach((account) => {
    setAccountPosts(db, {
      userId: account.userId,
      accountId: account.id,
      enabled: true,
      now: DUE,
    });
  });
  const route = createRoute(
    db,
    {
      channelId: '10000000000000010',
      channelName: 'weekly',
      type: 'weekly_shared',
      minValue: null,
      enabled: true,
    },
    admin,
  );
  return { run: withThird, db, f, third, accounts, route };
}

const rows = (db: ReturnType<typeof setup>['db']) =>
  db.select().from(discordOutbox).orderBy(discordOutbox.id).all();

describe('the shared weekly summary', () => {
  it('sums every account with posts on, counting users, once per week and route', () => {
    const { db } = setup();
    queueWeeklySummaries(db, { now: new Date(DUE.getTime() - 1), timeZone: UTC });
    expect(rows(db)).toEqual([]);
    queueWeeklySummaries(db, { now: DUE, timeZone: UTC });
    queueWeeklySummaries(db, { now: new Date(DUE.getTime() + 60_000), timeZone: UTC });
    const [row, ...more] = rows(db);
    expect(more).toEqual([]);
    expect(row).toMatchObject({
      week: '2026-W50',
      userId: null,
      accountId: null,
      eventId: null,
      status: 'pending',
    });
    const payload = JSON.parse(row?.payload ?? '{}') as WeeklySharedPayload;
    expect(payload).toMatchObject({
      kind: 'weekly_shared',
      firstDay: '2026-12-07',
      lastDay: '2026-12-13',
      players: 3,
      minPlayers: 3,
    });
    expect(payload.totals).toMatchObject({
      lootValue: 2_000_900,
      bigDrops: 1,
      bestDrop: { itemId: 995, name: 'Coins', quantity: 2_000_000, geValue: 2_000_000 },
      // Nobody played the week before.
      previousPlayedSeconds: null,
    });
    expect(weeklyStatus(db)).toEqual({
      week: '2026-W50',
      status: 'waiting',
      players: 3,
      minPlayers: 3,
    });
  });

  it('skips the week with too few players, and leaves out disabled users', () => {
    const { db, third } = setup();
    db.update(users).set({ disabledAt: DUE.toISOString() }).where(eq(users.id, third)).run();
    queueWeeklySummaries(db, { now: DUE, timeZone: UTC });
    expect(rows(db).map((row) => row.status)).toEqual(['skipped']);
    expect(weeklyStatus(db)).toEqual({
      week: '2026-W50',
      status: 'skipped',
      players: 2,
      minPlayers: 3,
    });
    const payload = JSON.parse(rows(db)[0]?.payload ?? '{}') as WeeklySharedPayload;
    expect(payload.totals).toBeNull();
  });

  it('only counts accounts with posts on, and follows the admin minimum', () => {
    const { db } = setup({ thirdConsents: false });
    updateDiscordSettings(db, { weeklyMinPlayers: 2 }, admin);
    queueWeeklySummaries(db, { now: DUE, timeZone: UTC });
    const payload = JSON.parse(rows(db)[0]?.payload ?? '{}') as WeeklySharedPayload;
    expect(payload).toMatchObject({ players: 2, minPlayers: 2 });
    // The third user's 100 coins are not in it.
    expect(payload.totals?.lootValue).toBe(2_000_800);
  });

  it('is sent without an account, and expires on Wednesday noon', async () => {
    const { db } = setup();
    queueWeeklySummaries(db, { now: DUE, timeZone: UTC });
    const posts: { channelId: string; post: ChannelPost }[] = [];
    const client: Pick<DiscordClient, 'postMessage'> = {
      postMessage(channelId, post) {
        posts.push({ channelId, post });
        return Promise.resolve();
      },
    };
    let now = new Date('2026-12-16T12:00:00.000Z');
    const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
    const sender = createPostSender({ db, client, log, now: () => now, timeZone: UTC });
    await sender.run();
    expect(posts).toEqual([]);
    expect(rows(db)[0]?.status).toBe('expired');

    db.delete(discordOutbox).run();
    queueWeeklySummaries(db, { now: DUE, timeZone: UTC });
    now = DUE;
    await sender.run();
    expect(posts.map(({ post }) => post.embed.title)).toEqual(['Week 50 · 7–13 Dec']);
    expect(posts[0]?.post.embed.author).toBe('Weekly summary');
    expect(weeklyStatus(db)?.status).toBe('sent');
  });
});

describe('what the weekly summary looks like', () => {
  const payload: WeeklySharedPayload = {
    kind: 'weekly_shared',
    week: '2026-W49',
    start: '2026-11-29T23:00:00.000Z',
    end: '2026-12-06T23:00:00.000Z',
    firstDay: '2026-11-30',
    lastDay: '2026-12-06',
    players: 4,
    minPlayers: 3,
    totals: {
      playedSeconds: 223_800,
      previousPlayedSeconds: 200_000,
      xpGained: 12_300_000,
      levelsGained: 18,
      topSkills: [
        { skill: 'MINING', xp: 5_000_000 },
        { skill: 'SLAYER', xp: 4_100_000 },
        { skill: 'AGILITY', xp: 900_000 },
      ],
      lootValue: 1_200_000_000,
      bigDrops: 14,
      bestDrop: { itemId: 20997, name: 'Twisted bow', quantity: 1, geValue: 1_350_000_000 },
      bossKills: 1203,
      topBosses: [
        { boss: 'Vorkath', kills: 600 },
        { boss: 'Zulrah', kills: 400 },
        { boss: 'Chambers of Xeric', kills: 12 },
      ],
      pets: 1,
      clogItems: 35,
      quests: 0,
      diaryTiers: 2,
    },
  };

  it('shows totals in full rows of three, without names', () => {
    const post = weeklySharedPost(payload);
    expect(post.embed.author).toBe('Weekly summary');
    expect(post.embed.title).toBe('Week 49 · 30 Nov – 6 Dec');
    expect(post.embed.description).toBe(
      '**4** players played **62h 10m** together\n▲ 12% play time vs the week before',
    );
    expect(post.embed.fields).toEqual([
      { name: 'XP gained', value: '**12.3M**', inline: true },
      { name: 'Levels gained', value: '**18**', inline: true },
      { name: 'Boss kills', value: '**1,203**', inline: true },
      { name: 'Loot value', value: '**1.2B**', inline: true },
      { name: 'Drops ≥ 1M', value: '**14**', inline: true },
      { name: 'Pets', value: '**1**', inline: true },
      { name: 'Collection log', value: '**35**', inline: true },
      { name: 'Diary tiers', value: '**2**', inline: true },
      { name: 'Top skills', value: 'Mining **5M** · Slayer **4.1M** · Agility **900K**' },
      { name: 'Top bosses', value: 'Vorkath **600** · Zulrah **400** · Chambers of Xeric **12**' },
      { name: 'Best drop of the week', value: 'Twisted bow · **1.35B**' },
    ]);
    // A timestamp would show the week's end as "Yesterday at 00:00", and a
    // thumbnail would squeeze the grid.
    expect(post.embed.timestamp).toBeUndefined();
    expect(post.image).toBeUndefined();
    // A wide strip in the post colour makes the embed take the full width.
    const strip = PNG.sync.read(post.banner?.png ?? fail());
    expect(post.banner?.name).toBe('weekly.png');
    expect([strip.width, strip.height]).toEqual([BANNER_WIDTH, BANNER_HEIGHT]);
    expect([...strip.data.subarray(0, 4)]).toEqual([0xf0, 0x80, 0x3c, 255]);
    expect(post.footer).toEqual({ text: `${BRANDING.displayName} · no names, only totals` });
    // Nothing about a player: no names and no numbers per player.
    expect(JSON.stringify(post)).not.toMatch(/accountId|sessionId/);
  });

  it('compares with the week before only when enough players played then, and leaves out rare totals of 0', () => {
    const totals = payload.totals ?? fail();
    const post = weeklySharedPost({
      ...payload,
      totals: { ...totals, previousPlayedSeconds: null, pets: 0, clogItems: 0, diaryTiers: 0 },
    });
    expect(post.embed.description).toBe('**4** players played **62h 10m** together');
    // No pets, collection log items, quests or diary tiers: none of them shows.
    expect(post.embed.fields?.filter((field) => field.inline).map((field) => field.name)).toEqual([
      'XP gained',
      'Levels gained',
      'Boss kills',
      'Loot value',
      'Drops ≥ 1M',
    ]);
    expect(weekChange(90, 100)).toBe('▼ 10%');
    expect(weekChange(100, 0)).toBeNull();
  });

  it('formats days and hours', () => {
    expect(dayRange('2026-12-07', '2026-12-13')).toBe('7–13 Dec');
    expect(formatHours(45 * 60)).toBe('45m');
  });
});

function fail(): never {
  throw new Error('no totals');
}
