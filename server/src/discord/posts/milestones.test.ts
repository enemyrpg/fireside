import type { DiscordRouteType, Event } from '@fireside/shared';
import { describe, expect, it } from 'vitest';
import { discordOutbox } from '../../db/schema.js';
import { storeEvents } from '../../ingest/store.js';
import { emptyRun, eventFactory, ingestBatch } from '../../projections/testing.js';
import { FIRST_USER_ID } from '../../users/users.js';
import type { ChannelPost } from '../client.js';
import { accountPosts, setAccountPosts } from './consent.js';
import { buildPost } from './message.js';
import {
  combineMilestones,
  MILESTONE_MAX_WAIT_MS,
  MILESTONE_QUIET_MS,
  type MilestonePayload,
  type MilestonesPayload,
} from './milestones.js';
import { queueDiscordPosts } from './queue.js';
import { createRoute, updateRoute } from './routes.js';
import { createPostSender, RETRY_MS } from './sender.js';

// Milestones from one sync become one post per account and channel
// (docs/discord.md).

const CHANNEL = '10000000000000010';
const OTHER_CHANNEL = '10000000000000011';
const START = new Date('2026-12-15T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const at = (ms: number) => new Date(START.getTime() + ms);
const iso = (ms: number) => at(ms).toISOString();
const admin = { actorUserId: FIRST_USER_ID, now: START };
const author = { osrsName: 'Zezima', discordUserId: null };

const pb = (boss: string, seconds: number, extra: { teamSize?: number; ms?: number } = {}) =>
  ({
    kind: 'personal_best',
    occurredAt: iso(extra.ms ?? 0),
    boss,
    seconds,
    teamSize: extra.teamSize ?? null,
    killCount: 213,
  }) satisfies MilestonePayload;
const kc = (boss: string, killCount: number) =>
  ({ kind: 'kc_milestone', occurredAt: iso(0), boss, killCount }) satisfies MilestonePayload;
const quest = (...quests: string[]) =>
  ({ kind: 'quest', occurredAt: iso(0), quests }) satisfies MilestonePayload;

describe('combineMilestones', () => {
  it('keeps the fastest time per boss and team size, whatever the order', () => {
    const combined = combineMilestones([
      pb('Araxxor', 70),
      pb('Araxxor', 62.4, { ms: 1 }),
      pb('Araxxor', 65, { ms: 2 }),
      pb('Theatre of Blood', 900, { teamSize: 3 }),
      pb('Theatre of Blood', 1000, { teamSize: 2 }),
    ]) as MilestonesPayload;
    expect(combined.kind).toBe('milestones');
    expect(combined.occurredAt).toBe(iso(2));
    expect(combined.personalBests.map(({ boss, seconds }) => [boss, seconds])).toEqual([
      ['Araxxor', 62.4],
      ['Theatre of Blood', 900],
      ['Theatre of Blood', 1000],
    ]);
  });

  it('keeps the highest kill count per boss and level per skill', () => {
    const combined = combineMilestones([
      kc('Zulrah', 500),
      kc('Zulrah', 1000),
      { kind: 'level_up', occurredAt: iso(0), levels: [{ skill: 'MINING', level: 50 }] },
      {
        kind: 'level_up',
        occurredAt: iso(0),
        levels: [
          { skill: 'MINING', level: 60 },
          { skill: 'ATTACK', level: 70 },
        ],
      },
    ]) as MilestonesPayload;
    expect(combined.killCounts.map(({ killCount }) => killCount)).toEqual([1000]);
    expect(combined.levels).toEqual([
      { skill: 'MINING', level: 60 },
      { skill: 'ATTACK', level: 70 },
    ]);
  });

  it('uses the usual post when one thing or one listed kind is left', () => {
    expect(combineMilestones([pb('Araxxor', 70), pb('Araxxor', 62.4)])).toEqual(
      pb('Araxxor', 62.4),
    );
    expect(combineMilestones([kc('Zulrah', 500)])).toEqual(kc('Zulrah', 500));
    expect(combineMilestones([quest('A', 'B'), quest('B', 'C')])).toEqual(quest('A', 'B', 'C'));
  });
});

describe('a post with several milestones', () => {
  const everything = combineMilestones([
    pb('Araxxor', 62.4),
    pb('Zulrah', 58.2),
    kc('Zulrah', 500),
    quest('Dragon Slayer II', 'Monkey Madness II'),
    {
      kind: 'diary',
      occurredAt: iso(0),
      diaries: [{ region: 'VARROCK', tier: 'HARD' }],
    },
    { kind: 'level_up', occurredAt: iso(0), levels: [{ skill: 'MINING', level: 99 }] },
  ]);

  it('has a heading per kind, a line for each, and emojis', () => {
    const post = buildPost(everything, author, 'osrs', {
      icon: null,
      emojis: new Map([['BOSS:Zulrah', '<:z:1>']]),
    });
    expect(post.embed.author).toBe('Zezima');
    expect(post.embed.title).toBe('7 new milestones');
    expect(post.image).toBeUndefined();
    expect(post.embed.description).toBe(
      [
        '**Personal bests**',
        'Araxxor **1:02.40** · KC 213',
        '<:z:1> Zulrah **0:58.20** · KC 213',
        '',
        '**Kill counts**',
        '<:z:1> Zulrah **500** kills',
        '',
        '**Levels**',
        'Mining **99**',
        '',
        '**Quests**',
        'Dragon Slayer II',
        'Monkey Madness II',
        '',
        '**Achievement diaries**',
        'Varrock Hard Diary',
      ].join('\n'),
    );
  });

  it('lists at most 10 of a kind and stays within what Discord accepts', () => {
    const names = Array.from({ length: 12 }, (_, i) => `${'x'.repeat(500)}${String(i)}`);
    const post = buildPost(
      combineMilestones([kc('Zulrah', 500), quest(...names)]),
      author,
      'osrs',
      { icon: null },
    );
    expect(post.embed.title).toBe('13 new milestones');
    expect(post.embed.description.length).toBeLessThanOrEqual(4096);
    expect(post.embed.description.endsWith('\n…')).toBe(true);
    const short = Array.from({ length: 12 }, (_, i) => `Quest ${String(i)}`);
    expect(
      buildPost(combineMilestones([kc('Zulrah', 500), quest(...short)]), author, 'osrs', {
        icon: null,
      }).embed.description,
    ).toMatch(/Quest 9\n…and 2 more$/);
  });
});

function setup(routes: [DiscordRouteType, string][]) {
  const run = emptyRun();
  const f = eventFactory();
  ingestBatch(run, [f.sessionStart(START.toISOString())]);
  const db = run.database.db;
  const accountId = accountPosts(db, FIRST_USER_ID, true).accounts[0]?.accountId ?? 0;
  const routeIds = routes.map(
    ([type, channelId]) =>
      createRoute(
        db,
        {
          channelId,
          channelName: type,
          type,
          minValue: type === 'valuable_drop' ? 1_000_000 : null,
          enabled: true,
        },
        admin,
      ).id,
  );
  setAccountPosts(db, { userId: FIRST_USER_ID, accountId, enabled: true, now: START });

  let now = START;
  const posts: { channelId: string; post: ChannelPost }[] = [];
  const failures: Error[] = [];
  const quiet = () => undefined;
  const sender = createPostSender({
    db,
    client: {
      postMessage(channelId, post) {
        const failure = failures.shift();
        if (failure) return Promise.reject(failure);
        posts.push({ channelId, post });
        return Promise.resolve();
      },
    },
    log: { info: quiet, warn: quiet, error: quiet },
    now: () => now,
    timeZone: 'UTC',
  });
  const receive = (batch: readonly Event[], ms: number) =>
    storeEvents(
      db,
      batch.map((event, index) => ({ index, event, raw: { ...event } })),
      {
        userId: FIRST_USER_ID,
        apiKeyId: run.apiKeyId,
        receivedAt: iso(ms),
        onStored: queueDiscordPosts,
      },
    );
  const kill = (boss: string, killCount: number, seconds?: number, ms = 0): Event => {
    const event = f.kc(iso(ms), { killCount, ...(seconds ? { timeSeconds: seconds } : {}) });
    return {
      ...event,
      payload: { ...event.payload, boss, personalBest: seconds !== undefined },
    };
  };
  return {
    db,
    f,
    routeIds,
    posts,
    failures,
    receive,
    kill,
    rows: () => db.select().from(discordOutbox).all(),
    runAt: async (ms: number) => {
      now = at(ms);
      await sender.run();
    },
  };
}

describe('sending milestones', () => {
  it('sends one post for a sync, and drops and pets on their own', async () => {
    const t = setup([
      ['personal_best', CHANNEL],
      ['kc_milestone', CHANNEL],
      ['valuable_drop', CHANNEL],
      ['pet', CHANNEL],
    ]);
    t.receive(
      [
        t.kill('Araxxor', 212, 70),
        t.kill('Araxxor', 213, 62.4, 1),
        t.kill('Zulrah', 500, 58.2, 2),
        t.f.loot(iso(3), {
          items: [{ itemId: 1, name: 'Fang', quantity: 1, gePrice: 5_000_000, haPrice: 0 }],
          source: { type: 'NPC', name: 'Araxxor' },
        }),
        t.f.petDrop(iso(4)),
      ],
      0,
    );
    await t.runAt(MILESTONE_QUIET_MS - 1);
    expect(t.posts.filter(({ post }) => post.embed.title?.includes('milestones'))).toEqual([]);
    await t.runAt(MILESTONE_MAX_WAIT_MS);
    expect(t.posts).toHaveLength(3);
    const together = t.posts.filter(({ post }) => post.embed.title === '3 new milestones');
    expect(together).toHaveLength(1);
    expect(together[0]?.post.embed.description).not.toContain('1:10');
    expect(t.rows().every((row) => row.status === 'sent')).toBe(true);
    await t.runAt(HOUR);
    expect(t.posts).toHaveLength(3);
  });

  it('waits for the rest of a sync, but not for ever', async () => {
    const t = setup([['personal_best', CHANNEL]]);
    // A new one every 20 seconds.
    for (let ms = 0; ms < MILESTONE_MAX_WAIT_MS; ms += 20_000) {
      t.receive([t.kill('Araxxor', 200 + ms / 20_000, 100 - ms / 20_000, ms)], ms);
      await t.runAt(ms);
    }
    expect(t.posts).toEqual([]);
    await t.runAt(MILESTONE_MAX_WAIT_MS);
    expect(t.posts).toHaveLength(1);
    expect(t.posts[0]?.post.embed.description).toContain('**1:35**');
  });

  it('keeps channels apart', async () => {
    const t = setup([
      ['personal_best', CHANNEL],
      ['kc_milestone', OTHER_CHANNEL],
    ]);
    t.receive([t.kill('Zulrah', 500, 58.2)], 0);
    await t.runAt(MILESTONE_QUIET_MS);
    expect(t.posts.map(({ channelId, post }) => [channelId, post.embed.title])).toEqual([
      [CHANNEL, 'Zulrah'],
      [OTHER_CHANNEL, '500 Zulrah kills'],
    ]);
  });

  it('leaves out rows whose route is off or that are too old', async () => {
    const t = setup([
      ['personal_best', CHANNEL],
      ['kc_milestone', CHANNEL],
    ]);
    t.receive([t.kill('Zulrah', 500, 58.2)], 0);
    t.receive([t.kill('Araxxor', 213, 62.4, HOUR)], HOUR);
    updateRoute(t.db, t.routeIds[1] ?? 0, { enabled: false }, admin);
    // The Zulrah kill is over 6 hours old by now, the Araxxor one is not.
    await t.runAt(6 * HOUR + 1);
    expect(t.posts.map(({ post }) => post.embed.title)).toEqual(['Araxxor']);
    expect(
      t
        .rows()
        .map((row) => row.status)
        .sort(),
    ).toEqual(['cancelled', 'expired', 'sent']);
  });

  it('retries the whole post together, with what arrived since', async () => {
    const t = setup([
      ['personal_best', CHANNEL],
      ['kc_milestone', CHANNEL],
    ]);
    t.receive([t.kill('Zulrah', 500, 58.2)], 0);
    t.failures.push(Object.assign(new Error('fetch failed'), { code: 'ECONNRESET' }));
    await t.runAt(MILESTONE_QUIET_MS);
    expect(t.rows().map(({ status, attempts }) => [status, attempts])).toEqual([
      ['pending', 1],
      ['pending', 1],
    ]);
    t.receive([t.kill('Zulrah', 501, 57, MILESTONE_QUIET_MS)], MILESTONE_QUIET_MS);
    const retry = MILESTONE_QUIET_MS + RETRY_MS[0];
    await t.runAt(retry - 1);
    expect(t.posts).toEqual([]);
    await t.runAt(retry);
    expect(t.posts).toHaveLength(1);
    expect(t.posts[0]?.post.embed.description).toContain('**0:57** · KC 501');
    expect(t.rows().every((row) => row.status === 'sent')).toBe(true);

    // A refusal fails them all at once.
    t.receive([t.kill('Vorkath', 1000, 50, HOUR)], HOUR);
    t.failures.push(Object.assign(new Error('Missing Access'), { status: 403, code: 50001 }));
    await t.runAt(HOUR + MILESTONE_QUIET_MS);
    expect(t.rows().filter((row) => row.status === 'failed')).toHaveLength(2);
  });
});
