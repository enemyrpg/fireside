import { BRANDING } from '@fireside/shared';
import { describe, expect, it } from 'vitest';
import { accountIds, discordOutbox } from '../../db/schema.js';
import { emptyRun, eventFactory, ingestBatch, sessionIdOf } from '../../projections/testing.js';
import { FIRST_USER_ID } from '../../users/users.js';
import type { ChannelPost, DiscordClient } from '../client.js';
import { accountPosts, PostsOffError, setAccountPosts } from './consent.js';
import { weeklyAccountPost } from './message.js';
import { createRoute } from './routes.js';
import { createPostSender } from './sender.js';
import { queueWeeklySummaries, weeklyStatus, type WeeklyAccountPayload } from './weekly.js';

// An account's own weekly summary (docs/discord.md): on Mondays from noon,
// for accounts whose user said yes to it as well as to posts.

const UTC = 'UTC';
// 2026-W50 is Monday 7 – Sunday 13 December; its summary is due Monday 14 at noon.
const IN_WEEK = '2026-12-09T18:00:00.000Z';
const WEEK_BEFORE = '2026-12-02T18:00:00.000Z';
const DUE = new Date('2026-12-14T12:00:00.000Z');
const admin = { actorUserId: FIRST_USER_ID, now: DUE };

/** User 1 with three accounts: one active in 2026-W50, one active only before, one more. */
function setup() {
  const run = emptyRun();
  const db = run.database.db;
  const f = eventFactory();
  const at = (_time: string, hash: string) => ({
    accountHash: hash,
    sessionId: sessionIdOf(Number(hash)),
  });
  ingestBatch(run, [
    f.sessionStart(WEEK_BEFORE, { ...at(WEEK_BEFORE, '1001'), displayName: 'Zezima' }),
    f.sessionEnd('2026-12-02T20:00:00.000Z', at(WEEK_BEFORE, '1001')),
    f.sessionStart(IN_WEEK, { ...at(IN_WEEK, '1001'), displayName: 'Zezima' }),
    f.loot('2026-12-09T19:00:00.000Z', { ...at(IN_WEEK, '1001'), geValue: 3_000_000 }),
    f.sessionEnd('2026-12-09T21:00:00.000Z', at(IN_WEEK, '1001')),
    f.sessionStart(WEEK_BEFORE, { ...at(WEEK_BEFORE, '1002'), displayName: 'Idle' }),
    f.sessionEnd('2026-12-02T19:00:00.000Z', at(WEEK_BEFORE, '1002')),
  ]);
  const [active, idle] = db.select().from(accountIds).orderBy(accountIds.id).all();
  if (!active || !idle) throw new Error('accounts missing');
  for (const account of [active, idle]) {
    setAccountPosts(db, {
      userId: FIRST_USER_ID,
      accountId: account.id,
      enabled: true,
      weekly: true,
      now: DUE,
    });
  }
  const route = createRoute(
    db,
    {
      channelId: '10000000000000011',
      channelName: 'weekly',
      type: 'weekly_account',
      minValue: null,
      enabled: true,
    },
    admin,
  );
  return { db, active: active.id, idle: idle.id, route };
}

const rows = (db: ReturnType<typeof setup>['db']) =>
  db.select().from(discordOutbox).orderBy(discordOutbox.id).all();

function sender(db: ReturnType<typeof setup>['db'], now: () => Date) {
  const posts: { channelId: string; post: ChannelPost }[] = [];
  const client: Pick<DiscordClient, 'postMessage'> = {
    postMessage(channelId, post) {
      posts.push({ channelId, post });
      return Promise.resolve();
    },
  };
  const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
  return { posts, sender: createPostSender({ db, client, log, now, timeZone: UTC }) };
}

describe('the consent for an account’s own weekly summary', () => {
  it('is off by default, needs posts on, and goes off with them', () => {
    const { db, active } = setup();
    const own = () => accountPosts(db, FIRST_USER_ID, true).accounts;
    expect(own().map(({ enabled, weekly }) => ({ enabled, weekly }))).toEqual([
      { enabled: true, weekly: true },
      { enabled: true, weekly: true },
    ]);
    setAccountPosts(db, { userId: FIRST_USER_ID, accountId: active, enabled: false, now: DUE });
    expect(own()[0]).toMatchObject({ enabled: false, weekly: false });
    // Posts on again: the weekly summary stays off until the user says yes again.
    setAccountPosts(db, { userId: FIRST_USER_ID, accountId: active, enabled: true, now: DUE });
    expect(own()[0]).toMatchObject({ enabled: true, weekly: false });
    setAccountPosts(db, { userId: FIRST_USER_ID, accountId: active, enabled: false, now: DUE });
    expect(() =>
      setAccountPosts(db, { userId: FIRST_USER_ID, accountId: active, weekly: true, now: DUE }),
    ).toThrow(PostsOffError);
    // Both at once is fine.
    setAccountPosts(db, {
      userId: FIRST_USER_ID,
      accountId: active,
      enabled: true,
      weekly: true,
      now: DUE,
    });
    expect(own()[0]).toMatchObject({ enabled: true, weekly: true });
  });
});

describe('an account’s own weekly summary', () => {
  it('is added once per week, route and account, and skipped for a week with nothing in it', () => {
    const { db, active, idle, route } = setup();
    queueWeeklySummaries(db, { now: DUE, timeZone: UTC });
    queueWeeklySummaries(db, { now: new Date(DUE.getTime() + 60_000), timeZone: UTC });
    expect(
      rows(db).map(({ accountId, userId, routeId, week, status }) => ({
        accountId,
        userId,
        routeId,
        week,
        status,
      })),
    ).toEqual([
      {
        accountId: active,
        userId: FIRST_USER_ID,
        routeId: route.id,
        week: '2026-W50',
        status: 'pending',
      },
      {
        accountId: idle,
        userId: FIRST_USER_ID,
        routeId: route.id,
        week: '2026-W50',
        status: 'skipped',
      },
    ]);
    const payload = JSON.parse(rows(db)[0]?.payload ?? '{}') as WeeklyAccountPayload;
    expect(payload).toMatchObject({
      kind: 'weekly_account',
      week: '2026-W50',
      firstDay: '2026-12-07',
      lastDay: '2026-12-13',
    });
    expect(payload.totals).toMatchObject({ lootValue: 3_000_000, bigDrops: 1 });
    // Not the shared summary's status.
    expect(weeklyStatus(db)).toBeNull();
  });

  it('is only made for accounts whose user said yes to it', () => {
    const { db, active, idle } = setup();
    setAccountPosts(db, { userId: FIRST_USER_ID, accountId: active, weekly: false, now: DUE });
    setAccountPosts(db, { userId: FIRST_USER_ID, accountId: idle, enabled: false, now: DUE });
    queueWeeklySummaries(db, { now: DUE, timeZone: UTC });
    expect(rows(db)).toEqual([]);
  });

  it('is cancelled when the user says no before it goes, and expires on Wednesday noon', async () => {
    const { db, active } = setup();
    queueWeeklySummaries(db, { now: DUE, timeZone: UTC });
    setAccountPosts(db, { userId: FIRST_USER_ID, accountId: active, weekly: false, now: DUE });
    expect(rows(db).map((row) => row.status)).toEqual(['cancelled', 'skipped']);

    db.delete(discordOutbox).run();
    setAccountPosts(db, { userId: FIRST_USER_ID, accountId: active, weekly: true, now: DUE });
    queueWeeklySummaries(db, { now: DUE, timeZone: UTC });
    const late = sender(db, () => new Date('2026-12-16T12:00:00.000Z'));
    await late.sender.run();
    expect(late.posts).toEqual([]);
    expect(rows(db)[0]?.status).toBe('expired');
  });

  it('is posted with the account’s name', async () => {
    const { db } = setup();
    queueWeeklySummaries(db, { now: DUE, timeZone: UTC });
    const { posts, sender: send } = sender(db, () => DUE);
    await send.run();
    expect(posts).toHaveLength(1);
    expect(posts[0]?.post.embed).toMatchObject({
      author: 'Zezima',
      title: 'Week 50 · 7–13 Dec',
      // Loot but no play time recorded in the week.
      description: 'Last week in numbers',
    });
    expect(rows(db)[0]?.status).toBe('sent');
  });
});

describe('what an account’s own weekly summary looks like', () => {
  const payload: WeeklyAccountPayload = {
    kind: 'weekly_account',
    week: '2026-W50',
    start: '2026-12-06T23:00:00.000Z',
    end: '2026-12-13T23:00:00.000Z',
    firstDay: '2026-12-07',
    lastDay: '2026-12-13',
    totals: {
      playedSeconds: 45_000,
      previousPlayedSeconds: null,
      xpGained: 2_400_000,
      levelsGained: 3,
      topSkills: [{ skill: 'SLAYER', xp: 1_200_000 }],
      lootValue: 18_500_000,
      bigDrops: 2,
      bestDrop: { itemId: 11286, name: 'Draconic visage', quantity: 1, geValue: 2_850_000 },
      bossKills: 120,
      topBosses: [{ boss: 'Vorkath', kills: 120 }],
      pets: 1,
      clogItems: 0,
      quests: 0,
      diaryTiers: 0,
    },
  };

  it('has the name, the play time and the same grid as the shared summary', () => {
    const post = weeklyAccountPost(
      payload,
      { osrsName: 'Zezima', discordUserId: '3'.repeat(18) },
      'both',
    );
    expect(post.embed.author).toBe('Zezima');
    expect(post.embed.title).toBe('Week 50 · 7–13 Dec');
    // No week before to compare with: no change line.
    expect(post.embed.description).toBe(`<@${'3'.repeat(18)}>\nPlayed **12h 30m**`);
    expect(post.embed.fields).toEqual([
      { name: 'XP gained', value: '**2.4M**', inline: true },
      { name: 'Levels gained', value: '**3**', inline: true },
      { name: 'Boss kills', value: '**120**', inline: true },
      { name: 'Loot value', value: '**18.5M**', inline: true },
      { name: 'Drops ≥ 1M', value: '**2**', inline: true },
      { name: 'Pets', value: '**1**', inline: true },
      { name: 'Top skills', value: 'Slayer **1.2M**' },
      { name: 'Top bosses', value: 'Vorkath **120**' },
      { name: 'Best drop of the week', value: 'Draconic visage · **2.85M**' },
    ]);
    expect(post.footer).toEqual({ text: `${BRANDING.displayName} · weekly summary` });
    expect(post.banner?.name).toBe('weekly.png');
    expect(post.image).toBeUndefined();
  });

  it('compares the play time with the account’s week before', () => {
    if (!payload.totals) throw new Error('totals missing');
    const post = weeklyAccountPost(
      { ...payload, totals: { ...payload.totals, previousPlayedSeconds: 30_000 } },
      { osrsName: 'Zezima', discordUserId: null },
      'osrs',
    );
    expect(post.embed.description).toBe('Played **12h 30m**\n▲ 50% play time vs the week before');
  });
});
