import { createHash } from 'node:crypto';
import { makeSolidPng, type Event, type LootItem } from '@fireside/shared';
import { PNG } from 'pngjs';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { createApiKey } from '../../auth/api-keys.js';
import { discordLinks, discordOutbox, events, itemIcons } from '../../db/schema.js';
import { storeEvents } from '../../ingest/store.js';
import {
  projectPending,
  rebuildProjections,
  reprocessFailed,
} from '../../projections/framework.js';
import { PROJECTIONS } from '../../projections/index.js';
import {
  emptyRun,
  eventFactory,
  ingestBatch,
  ownedBy,
  SECOND_USER_ID,
  sessionIdOf,
  type TestRun,
} from '../../projections/testing.js';
import { testConfig, TEST_OWNER } from '../../test-utils.js';
import { FIRST_USER_ID } from '../../users/users.js';
import type { ChannelPost, DiscordClient } from '../client.js';
import { updateDiscordSettings } from '../settings.js';
import { accountPosts, setAccountPosts } from './consent.js';
import { scaleIcon } from './icon-scale.js';
import { dropPost, formatGp, POST_COLOR, postPeople, PURPLE_COLOR } from './message.js';
import { queueDiscordPosts, type DropPostPayload } from './queue.js';
import { createRoute, deleteRoute, outboxStatus, updateRoute } from './routes.js';
import { createPostSender, ICON_WAIT_MS, KEEP_FINISHED_MS, RETRY_MS } from './sender.js';

// Posts in Discord (docs/discord.md): the outbox is filled only when a new
// drop arrives, for accounts whose user said yes, and sent by the bot.

const CHANNEL = '10000000000000010';
const OTHER_CHANNEL = '10000000000000011';
const START = new Date('2026-12-15T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const at = (ms: number) => new Date(START.getTime() + ms);
const admin = { actorUserId: FIRST_USER_ID, now: START };

const item = (
  itemId: number,
  quantity: number,
  gePrice: number,
  name = `Item ${String(itemId)}`,
): LootItem => ({
  itemId,
  name,
  quantity,
  gePrice,
  haPrice: 0,
});

/** A run where user 1 has one account (seen through a session start). */
function setup() {
  const run = emptyRun();
  const f = eventFactory();
  ingestBatch(run, [f.sessionStart(START.toISOString())]);
  const db = run.database.db;
  const accountId = accountPosts(db, FIRST_USER_ID, true).accounts[0]?.accountId ?? 0;
  return { run, db, f, accountId };
}

/** Stores events as the ingest route does with the bot on, received at `receivedAt`. */
function receive(run: TestRun, batch: readonly Event[], receivedAt: Date, userId = FIRST_USER_ID) {
  const apiKeyId = run.apiKeyIds?.get(userId) ?? run.apiKeyId;
  return storeEvents(
    run.database.db,
    batch.map((event, index) => ({ index, event, raw: { ...event } })),
    { userId, apiKeyId, receivedAt: receivedAt.toISOString(), onStored: queueDiscordPosts },
  );
}

const outbox = (run: TestRun) =>
  run.database.db.select().from(discordOutbox).orderBy(discordOutbox.id).all();

describe('the Discord outbox', () => {
  it('queues a drop with an item worth the route minimum, once per route, most valuable first', () => {
    const { run, db, f, accountId } = setup();
    const low = createRoute(
      db,
      {
        channelId: CHANNEL,
        channelName: 'drops',
        type: 'valuable_drop',
        minValue: 1_000_000,
        enabled: true,
      },
      admin,
    );
    const high = createRoute(
      db,
      {
        channelId: OTHER_CHANNEL,
        channelName: 'big',
        type: 'valuable_drop',
        minValue: 10_000_000,
        enabled: true,
      },
      admin,
    );
    setAccountPosts(db, { userId: FIRST_USER_ID, accountId, enabled: true, now: START });

    // Per item: 2 × 600K = 1.2M counts; 30 × 50K = 1.5M counts; 400K alone doesn't.
    const drop = f.loot(at(-60_000).toISOString(), {
      items: [item(1, 1, 400_000), item(2, 2, 600_000), item(3, 30, 50_000)],
      killCount: 12,
    });
    receive(run, [drop], START);
    const rows = outbox(run);
    expect(rows.map((row) => [row.routeId, row.status])).toEqual([[low.id, 'pending']]);
    const payload = JSON.parse(rows[0]?.payload ?? '{}') as DropPostPayload;
    expect(payload.items.map((i) => i.itemId)).toEqual([3, 2]);
    expect(payload).toMatchObject({
      kind: 'valuable_drop',
      killCount: 12,
      occurredAt: drop.occurredAt,
    });

    // A 12M item goes to both routes.
    receive(run, [f.loot(START.toISOString(), { items: [item(4, 1, 12_000_000)] })], START);
    expect(
      outbox(run)
        .slice(1)
        .map((row) => row.routeId),
    ).toEqual([low.id, high.id]);
  });

  it('queues nothing without consent, without an enabled route, for duplicates, or for other types', () => {
    const { run, db, f, accountId } = setup();
    const valuable = () => f.loot(START.toISOString(), { items: [item(1, 1, 5_000_000)] });
    const route = createRoute(
      db,
      {
        channelId: CHANNEL,
        channelName: 'drops',
        type: 'valuable_drop',
        minValue: 1_000_000,
        enabled: true,
      },
      admin,
    );
    receive(run, [valuable()], START);
    expect(outbox(run)).toEqual([]);

    setAccountPosts(db, { userId: FIRST_USER_ID, accountId, enabled: true, now: START });
    updateRoute(db, route.id, { enabled: false }, admin);
    receive(run, [valuable()], START);
    expect(outbox(run)).toEqual([]);

    updateRoute(db, route.id, { enabled: true }, admin);
    const once = valuable();
    receive(run, [once, once], START);
    receive(run, [once], START);
    receive(run, [f.sessionStart(START.toISOString())], START);
    expect(outbox(run)).toHaveLength(1);
  });

  it("never queues another user's account, or an account nobody said yes for", () => {
    const { run, db, f, accountId } = setup();
    createRoute(
      db,
      {
        channelId: CHANNEL,
        channelName: 'drops',
        type: 'valuable_drop',
        minValue: 1,
        enabled: true,
      },
      admin,
    );
    setAccountPosts(db, { userId: FIRST_USER_ID, accountId, enabled: true, now: START });
    // Same account hash, other user: another account, without consent.
    const theirs = ownedBy(SECOND_USER_ID, [
      f.sessionStart(START.toISOString(), { sessionId: sessionIdOf(9) }),
      f.loot(START.toISOString(), { sessionId: sessionIdOf(9), items: [item(1, 1, 5_000_000)] }),
    ]);
    ingestBatch(run, theirs.slice(0, 1));
    receive(run, theirs.slice(1), START, SECOND_USER_ID);
    expect(outbox(run)).toEqual([]);
    // Nor can user 2 turn it on for user 1's account.
    expect(
      setAccountPosts(db, { userId: SECOND_USER_ID, accountId, enabled: false, now: START }),
    ).toBe(false);
  });

  it('skips drops older than 6 hours when they arrive, unless the admin turned that off', () => {
    const { run, db, f, accountId } = setup();
    createRoute(
      db,
      {
        channelId: CHANNEL,
        channelName: 'drops',
        type: 'valuable_drop',
        minValue: 1,
        enabled: true,
      },
      admin,
    );
    setAccountPosts(db, { userId: FIRST_USER_ID, accountId, enabled: true, now: START });
    const old = () => f.loot(at(-6 * HOUR - 1).toISOString(), { items: [item(1, 1, 5)] });
    receive(run, [f.loot(at(-6 * HOUR).toISOString(), { items: [item(1, 1, 5)] }), old()], START);
    expect(outbox(run)).toHaveLength(1);
    updateDiscordSettings(db, { skipOldDrops: false }, admin);
    receive(run, [old()], START);
    expect(outbox(run)).toHaveLength(2);
  });

  it('is never filled by a rebuild, a reprocess or startup projection', () => {
    const { run, db, f, accountId } = setup();
    createRoute(
      db,
      {
        channelId: CHANNEL,
        channelName: 'drops',
        type: 'valuable_drop',
        minValue: 1,
        enabled: true,
      },
      admin,
    );
    setAccountPosts(db, { userId: FIRST_USER_ID, accountId, enabled: true, now: START });
    // Stored before consent: never posted, whatever is replayed later.
    ingestBatch(run, [f.loot(START.toISOString(), { items: [item(1, 1, 5)] })]);
    receive(run, [f.loot(START.toISOString(), { items: [item(2, 1, 5)] })], START);
    expect(outbox(run)).toHaveLength(1);
    const options = { projections: PROJECTIONS, now: () => START };
    rebuildProjections(db, options);
    db.update(events).set({ processedAt: null }).run();
    projectPending(db, options);
    reprocessFailed(db, options);
    expect(outbox(run)).toHaveLength(1);
  });

  it('is filled by POST /api/v1/ingest only when DISCORD_ENABLED is on', async () => {
    for (const enabled of [false, true]) {
      const { run, db, f, accountId } = setup();
      createRoute(
        db,
        {
          channelId: CHANNEL,
          channelName: 'drops',
          type: 'valuable_drop',
          minValue: 1,
          enabled: true,
        },
        admin,
      );
      setAccountPosts(db, { userId: FIRST_USER_ID, accountId, enabled: true, now: START });
      const app = buildApp({
        db: run.database,
        config: testConfig({ DISCORD_ENABLED: String(enabled), DISCORD_GUILD_ID: '1'.repeat(18) }),
        ingest: { now: () => START },
      });
      try {
        const { key } = createApiKey(db, TEST_OWNER, 'PC');
        const response = await app.inject({
          method: 'POST',
          url: '/api/v1/ingest',
          headers: { authorization: `Bearer ${key}` },
          payload: { events: [f.loot(START.toISOString(), { items: [item(1, 1, 5)] })] },
        });
        expect(response.statusCode, response.body).toBe(200);
        expect(outbox(run)).toHaveLength(enabled ? 1 : 0);
      } finally {
        await app.close();
      }
    }
  });
});

describe('consent per account', () => {
  it('is off by default, lists only your own accounts, and turning it off drops waiting posts', () => {
    const { run, db, f, accountId } = setup();
    ingestBatch(
      run,
      ownedBy(SECOND_USER_ID, [
        f.sessionStart(START.toISOString(), { accountHash: '42', sessionId: sessionIdOf(5) }),
      ]),
    );
    expect(accountPosts(db, FIRST_USER_ID, true)).toEqual({
      available: false,
      sharing: { routes: [], postNames: 'osrs', skipOldDrops: true },
      accounts: [{ accountId, name: expect.any(String) as string, enabled: false }],
    });
    createRoute(
      db,
      {
        channelId: CHANNEL,
        channelName: 'drops',
        type: 'valuable_drop',
        minValue: 1,
        enabled: true,
      },
      admin,
    );
    expect(accountPosts(db, FIRST_USER_ID, true).available).toBe(true);
    expect(accountPosts(db, FIRST_USER_ID, false).available).toBe(false);
    // Users see the routes that are on, never a channel ID.
    createRoute(
      db,
      {
        channelId: CHANNEL,
        channelName: 'off',
        type: 'valuable_drop',
        minValue: 5,
        enabled: false,
      },
      admin,
    );
    expect(accountPosts(db, FIRST_USER_ID, true).sharing.routes).toEqual([
      { type: 'valuable_drop', channelName: 'drops', minValue: 1 },
    ]);

    setAccountPosts(db, { userId: FIRST_USER_ID, accountId, enabled: true, now: START });
    receive(run, [f.loot(START.toISOString(), { items: [item(1, 1, 5)] })], START);
    setAccountPosts(db, { userId: FIRST_USER_ID, accountId, enabled: false, now: START });
    expect(outbox(run).map((row) => row.status)).toEqual(['cancelled']);
    expect(accountPosts(db, FIRST_USER_ID, true).accounts[0]?.enabled).toBe(false);
  });
});

/** A fake that records posts and fails as told. */
function fakeClient() {
  const posts: { channelId: string; post: ChannelPost }[] = [];
  const failures: Error[] = [];
  const client: Pick<DiscordClient, 'postMessage'> = {
    postMessage(channelId, post) {
      const failure = failures.shift();
      if (failure !== undefined) return Promise.reject(failure);
      posts.push({ channelId, post });
      return Promise.resolve();
    },
  };
  return { client, posts, failures };
}

function senderFor(run: TestRun) {
  const fake = fakeClient();
  const lines: { level: string; obj: object; msg: string }[] = [];
  let now = START;
  const log = {
    info: (obj: object, msg: string) => lines.push({ level: 'info', obj, msg }),
    warn: (obj: object, msg: string) => lines.push({ level: 'warn', obj, msg }),
    error: (obj: object, msg: string) => lines.push({ level: 'error', obj, msg }),
  };
  const sender = createPostSender({
    db: run.database.db,
    client: fake.client,
    log,
    now: () => now,
  });
  return { ...fake, lines, sender, setNow: (date: Date) => (now = date) };
}

function withQueuedDrop(options: { icon?: boolean } = {}) {
  const context = setup();
  const { run, db, f, accountId } = context;
  const route = createRoute(
    db,
    {
      channelId: CHANNEL,
      channelName: 'drops',
      type: 'valuable_drop',
      minValue: 1_000_000,
      enabled: true,
    },
    admin,
  );
  setAccountPosts(db, { userId: FIRST_USER_ID, accountId, enabled: true, now: START });
  if (options.icon) {
    const png = Buffer.from('not really a png');
    db.insert(itemIcons)
      .values({
        itemId: 11286,
        png,
        sha256: createHash('sha256').update(png).digest('hex'),
        width: 1,
        height: 1,
        updatedAt: START.toISOString(),
      })
      .run();
  }
  receive(
    run,
    [
      f.loot(START.toISOString(), {
        items: [item(11286, 1, 2_850_000, 'Draconic visage')],
        killCount: 412,
        source: { type: 'NPC', name: 'Vorkath' },
      }),
    ],
    START,
  );
  return { ...context, route, ...senderFor(run) };
}

describe('sending posts', () => {
  it('sends a drop with its icon at once, in Ember orange, with the OSRS name', async () => {
    const { run, sender, posts } = withQueuedDrop({ icon: true });
    await sender.run();
    expect(posts).toHaveLength(1);
    const [{ channelId, post } = { channelId: '', post: undefined }] = posts;
    expect(channelId).toBe(CHANNEL);
    expect(post?.image?.name).toBe('item-11286.png');
    expect(post?.embed.color).toBe(0xf0803c);
    expect(post?.embed.title).toBe('Draconic visage');
    expect(post?.embed.description).toBe('**2.85M** from Vorkath · KC 412');
    expect(outbox(run)[0]?.status).toBe('sent');
    await sender.run();
    expect(posts).toHaveLength(1);
  });

  it('waits up to 2 minutes for a missing icon, then sends without it', async () => {
    const { run, sender, posts, setNow } = withQueuedDrop();
    await sender.run();
    expect(posts).toEqual([]);
    setNow(at(ICON_WAIT_MS - 1));
    await sender.run();
    expect(posts).toEqual([]);
    setNow(at(ICON_WAIT_MS));
    await sender.run();
    expect(posts).toHaveLength(1);
    expect(posts[0]?.post.image).toBeUndefined();
    expect(outbox(run)[0]?.status).toBe('sent');

    // An icon that arrives during the wait is used at once.
    const again = withQueuedDrop();
    await again.sender.run();
    const png = Buffer.from('icon');
    again.db
      .insert(itemIcons)
      .values({
        itemId: 11286,
        png,
        sha256: createHash('sha256').update(png).digest('hex'),
        width: 1,
        height: 1,
        updatedAt: START.toISOString(),
      })
      .run();
    // The row waits until its deadline, so the next run after the icon sends it.
    again.db.update(discordOutbox).set({ nextAttemptAt: START.toISOString() }).run();
    await again.sender.run();
    expect(again.posts[0]?.post.image?.name).toBe('item-11286.png');
  });

  it('retries network errors with growing waits, then fails; refusals fail at once', async () => {
    const { run, sender, failures, lines, setNow } = withQueuedDrop({ icon: true });
    const network = Object.assign(new Error('fetch failed'), { code: 'ECONNRESET' });
    failures.push(network, network, network, network, network);
    let now = START;
    for (const wait of RETRY_MS) {
      await sender.run();
      expect(outbox(run)[0]?.status).toBe('pending');
      // Not before the wait is over.
      now = new Date(now.getTime() + wait - 1);
      setNow(now);
      await sender.run();
      now = new Date(now.getTime() + 1);
      setNow(now);
    }
    await sender.run();
    expect(outbox(run)[0]).toMatchObject({ status: 'failed', attempts: 5 });
    expect(lines.filter(({ level }) => level === 'warn')).toHaveLength(5);

    const refused = withQueuedDrop({ icon: true });
    refused.failures.push(
      Object.assign(new Error('Missing Permissions'), { status: 403, code: 50013 }),
    );
    await refused.sender.run();
    expect(outbox(refused.run)[0]).toMatchObject({ status: 'failed', attempts: 1 });
    expect(outboxStatus(refused.db)).toMatchObject({
      waiting: 0,
      lastError: expect.stringMatching(/^Discord answered 403/) as string,
      lastErrorAt: START.toISOString(),
    });
    // The log has the status, never the post, the channel or the name.
    const logged = JSON.stringify(refused.lines);
    expect(logged).not.toContain(CHANNEL);
    expect(logged).not.toContain('Draconic');
  });

  it('cancels posts when consent or the route is gone, and expires old ones', async () => {
    const consent = withQueuedDrop({ icon: true });
    setAccountPosts(consent.db, {
      userId: FIRST_USER_ID,
      accountId: consent.accountId,
      enabled: false,
      now: START,
    });
    await consent.sender.run();
    expect(consent.posts).toEqual([]);
    expect(outbox(consent.run)[0]?.status).toBe('cancelled');

    const routeOff = withQueuedDrop({ icon: true });
    updateRoute(routeOff.db, routeOff.route.id, { enabled: false }, admin);
    await routeOff.sender.run();
    expect(outbox(routeOff.run)[0]?.status).toBe('cancelled');

    const deleted = withQueuedDrop({ icon: true });
    deleteRoute(deleted.db, deleted.route.id, admin);
    expect(outbox(deleted.run)).toEqual([]);

    const late = withQueuedDrop({ icon: true });
    late.setNow(at(6 * HOUR + 1));
    await late.sender.run();
    expect(outbox(late.run)[0]?.status).toBe('expired');

    const kept = withQueuedDrop({ icon: true });
    updateDiscordSettings(kept.db, { skipOldDrops: false }, admin);
    kept.setNow(at(6 * HOUR + 1));
    await kept.sender.run();
    expect(outbox(kept.run)[0]?.status).toBe('sent');
  });

  it('deletes finished posts after 30 days', async () => {
    const { run, sender, setNow } = withQueuedDrop({ icon: true });
    await sender.run();
    setNow(at(KEEP_FINISHED_MS));
    await sender.run();
    expect(outbox(run)).toHaveLength(1);
    setNow(at(KEEP_FINISHED_MS + 1));
    await sender.run();
    expect(outbox(run)).toEqual([]);
  });

  it('shows the name the admin chose, and mentions without a link fall back to the OSRS name', async () => {
    const { db, sender, posts } = withQueuedDrop({ icon: true });
    updateDiscordSettings(db, { postNames: 'both' }, admin);
    const discordUser = '3'.repeat(18);
    db.insert(discordLinks)
      .values({ userId: FIRST_USER_ID, discordUserId: discordUser, linkedAt: START.toISOString() })
      .run();
    await sender.run();
    expect(posts[0]?.post.embed.author).toBeDefined();
    expect(posts[0]?.post.embed.description).toBe(
      `<@${discordUser}>\n**2.85M** from Vorkath · KC 412`,
    );
    expect(
      db.select().from(discordLinks).where(eq(discordLinks.userId, FIRST_USER_ID)).all(),
    ).toHaveLength(1);
  });
});

describe('what a post looks like', () => {
  const payload: DropPostPayload = {
    kind: 'valuable_drop',
    occurredAt: START.toISOString(),
    source: { type: 'PLAYER', name: null },
    killCount: null,
    items: [{ itemId: 1, name: 'Item_*1*', quantity: 1000, gePrice: 2_500 }],
  };

  it('never names another player, escapes markdown and never shows a bare mention', () => {
    const post = dropPost(payload, { osrsName: 'Zezima_', discordUserId: null }, 'discord', null);
    // An author line shows plain text: the name needs no escaping there.
    expect(post.embed.author).toBe('Zezima_');
    expect(post.embed.title).toBe('Item\\_\\*1\\* ×1,000');
    expect(post.embed.description).toBe('**2.5M** from a player');
    expect(post.embed.timestamp).toBe(START.toISOString());
    expect(post.image).toBeUndefined();
  });

  it('shows the OSRS name, the mention or both', () => {
    const author = { osrsName: 'Zezima', discordUserId: '3'.repeat(18) };
    const mention = `<@${'3'.repeat(18)}>`;
    expect(postPeople(author, 'osrs')).toEqual({ name: 'Zezima', mention: null });
    expect(postPeople(author, 'discord')).toEqual({ name: null, mention });
    expect(postPeople(author, 'both')).toEqual({ name: 'Zezima', mention });
    expect(postPeople({ osrsName: null, discordUserId: null }, 'osrs')).toEqual({
      name: 'An account',
      mention: null,
    });
  });

  it('lists several items with their total, and makes a raid purple purple', () => {
    const raid: DropPostPayload = {
      kind: 'valuable_drop',
      occurredAt: START.toISOString(),
      source: { type: 'EVENT', name: 'Chambers of Xeric' },
      killCount: 87,
      items: [
        { itemId: 20997, name: 'Twisted bow', quantity: 1, gePrice: 1_350_000_000 },
        { itemId: 21047, name: 'Torn prayer scroll', quantity: 2, gePrice: 1_000_000 },
      ],
    };
    const post = dropPost(raid, { osrsName: 'Zezima', discordUserId: null }, 'osrs', null);
    expect(post.embed.title).toBe('Twisted bow + 1 more');
    expect(post.embed.description).toBe(
      'Twisted bow · **1.35B**\nTorn prayer scroll ×2 · **2M**\n' +
        '**1.35B** in total, raid purple from Chambers of Xeric · KC 87',
    );
    expect(post.embed.color).toBe(PURPLE_COLOR);
    // The same item from somewhere else is not a raid purple.
    const elsewhere = dropPost(
      { ...raid, source: { type: 'NPC', name: 'Vorkath' }, items: raid.items.slice(0, 1) },
      { osrsName: 'Zezima', discordUserId: null },
      'osrs',
      null,
    );
    expect(elsewhere.embed.color).toBe(POST_COLOR);
    expect(elsewhere.embed.description).toBe('**1.35B** from Vorkath · KC 87');
  });

  it('scales a small icon up sharply, and leaves large or broken ones alone', () => {
    const small = Buffer.from(makeSolidPng(30, 28, [200, 30, 30, 255]));
    const scaled = PNG.sync.read(scaleIcon(small));
    expect([scaled.width, scaled.height]).toEqual([60, 56]);
    expect([...scaled.data.subarray(0, 4)]).toEqual([200, 30, 30, 255]);
    const tiny = PNG.sync.read(scaleIcon(Buffer.from(makeSolidPng(16, 20, [1, 2, 3, 255]))));
    expect([tiny.width, tiny.height]).toEqual([48, 60]);
    const large = Buffer.from(makeSolidPng(64, 64, [1, 2, 3, 255]));
    expect(scaleIcon(large)).toBe(large);
    const broken = Buffer.from('not really a png');
    expect(scaleIcon(broken)).toBe(broken);
  });

  it('formats GP like the dashboard', () => {
    expect(
      [8866, 26_700, 175_000, 999_999, 12_080_000, 333_100_000, 2_130_000_000].map(formatGp),
    ).toEqual(['8,866', '26.7K', '175K', '1M', '12.08M', '333.1M', '2.13B']);
  });
});
