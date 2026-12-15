import { createHash } from 'node:crypto';
import { BRANDING, DISCORD_EMOJI_LIMIT, makeSolidPng } from '@fireside/shared';
import { describe, expect, it } from 'vitest';
import type { Db } from '../../db/index.js';
import { discordEmojis, itemIcons, namedIcons } from '../../db/schema.js';
import { emptyRun } from '../../projections/testing.js';
import { updateDiscordSettings } from '../settings.js';
import { emojiBefore, emojiKey } from './emoji-keys.js';
import {
  COIN_ICON_ITEM_IDS,
  createEmojiMaker,
  EMOJI_DELETES_PER_RUN,
  EMOJI_RETRY_MS,
  emojiIconsFor,
  emojiName,
  MAX_NEW_EMOJIS_PER_POST,
} from './emojis.js';
import {
  dropPost,
  kcPost,
  levelPost,
  pbPost,
  petPost,
  weeklySharedPost,
  type PostImages,
} from './message.js';
import type { PostPayload } from './queue.js';
import type { WeeklySharedPayload } from './weekly.js';

const START = new Date('2026-12-14T12:00:00.000Z');
const APP = '111111111111111111';
const AT = START.toISOString();

const kc = (boss: string): PostPayload => ({
  kind: 'kc_milestone',
  occurredAt: AT,
  boss,
  killCount: 1000,
});

function storeNamed(db: Db, kind: 'SKILL' | 'BOSS', key: string, rgb: number) {
  const png = Buffer.from(makeSolidPng(20, 20, [rgb, 0, 0, 255]));
  const sha256 = createHash('sha256').update(png).digest('hex');
  db.insert(namedIcons)
    .values({ kind, key, png, sha256, width: 20, height: 20, updatedAt: AT })
    .onConflictDoUpdate({
      target: [namedIcons.kind, namedIcons.key],
      set: { png, sha256 },
    })
    .run();
  return sha256;
}

function setup({ appId = APP }: { appId?: string | null } = {}) {
  const db = emptyRun().database.db;
  const made: { name: string; png: Buffer }[] = [];
  const deleted: string[] = [];
  const failures: Error[] = [];
  const deleteFailures: Error[] = [];
  const warnings: string[] = [];
  let now = START;
  let app = appId;
  const maker = createEmojiMaker({
    db,
    client: {
      createEmoji(_appId, name, png) {
        const failure = failures.shift();
        if (failure) return Promise.reject(failure);
        made.push({ name, png });
        return Promise.resolve(`2000000000000000${String(made.length).padStart(2, '0')}`);
      },
      deleteEmoji(_appId, emojiId) {
        const failure = deleteFailures.shift();
        if (failure) return Promise.reject(failure);
        deleted.push(emojiId);
        return Promise.resolve();
      },
    },
    log: {
      info: () => undefined,
      warn: (_obj, msg) => warnings.push(msg),
      error: (_obj, msg) => warnings.push(msg),
    },
    now: () => now,
    applicationId: () => app,
  });
  return {
    db,
    maker,
    made,
    deleted,
    failures,
    deleteFailures,
    warnings,
    setNow: (date: Date) => (now = date),
    setApp: (id: string | null) => (app = id),
    rows: () => db.select().from(discordEmojis).all(),
  };
}

/** Discord's answer as `@discordjs/rest` throws it. */
const answered = (status: number) => Object.assign(new Error('Discord'), { status });

describe('emoji names', () => {
  it('start with the short name, end with a bit of the hash, and fit Discord’s rules', () => {
    const sha = 'abcdef0123456789';
    expect(emojiName({ kind: 'BOSS', name: 'Vorkath' }, sha)).toBe(
      `${BRANDING.shortName}_vorkath_abcd`,
    );
    expect(emojiName({ kind: 'SKILL', name: 'RUNECRAFT' }, sha)).toBe(
      `${BRANDING.shortName}_runecraft_abcd`,
    );
    expect(emojiName({ kind: 'COINS' }, sha)).toBe(`${BRANDING.shortName}_coins_abcd`);
    const long = emojiName({ kind: 'BOSS', name: 'Tombs of Amascut: Expert Mode' }, sha);
    expect(long).toMatch(/^[a-z0-9_]{2,32}$/);
    expect(long.endsWith('_abcd')).toBe(true);
    expect(emojiName({ kind: 'BOSS', name: "Kree'Arra" }, sha)).toBe(
      `${BRANDING.shortName}_kree_arra_abcd`,
    );
    expect(emojiName({ kind: 'BOSS', name: '???' }, sha)).toBe(`${BRANDING.shortName}_icon_abcd`);
  });

  it('are found by the boss’s normalized name, whichever alias a post uses', () => {
    expect(emojiKey({ kind: 'BOSS', name: 'Vorkath' })).toBe(
      emojiKey({ kind: 'BOSS', name: 'vorkath' }),
    );
    const emojis = new Map([[emojiKey({ kind: 'SKILL', name: 'MINING' }), '<:m:1>']]);
    expect(emojiBefore(emojis, { kind: 'SKILL', name: 'MINING' })).toBe('<:m:1> ');
    expect(emojiBefore(emojis, { kind: 'SKILL', name: 'ATTACK' })).toBe('');
    expect(emojiBefore(undefined, { kind: 'COINS' })).toBe('');
  });
});

describe('the icons a post shows as emojis', () => {
  it('are skills, bosses and raids, and coins next to a drop’s value', () => {
    expect(emojiIconsFor(kc('Vorkath'))).toEqual([{ kind: 'BOSS', name: 'Vorkath' }]);
    expect(
      emojiIconsFor({
        kind: 'level_up',
        occurredAt: AT,
        levels: [
          { skill: 'ATTACK', level: 70 },
          { skill: 'MINING', level: 99 },
        ],
      }),
    ).toEqual([
      { kind: 'SKILL', name: 'MINING' },
      { kind: 'SKILL', name: 'ATTACK' },
    ]);
    expect(
      emojiIconsFor({
        kind: 'valuable_drop',
        occurredAt: AT,
        source: { type: 'NPC', name: 'Vorkath' },
        killCount: null,
        items: [],
      } as unknown as PostPayload),
    ).toEqual([{ kind: 'COINS' }]);
    expect(emojiIconsFor({ kind: 'quest', occurredAt: AT, quests: ['Cook’s Assistant'] })).toEqual(
      [],
    );
    // No item icons as emojis: a pet only gets its source's.
    expect(
      emojiIconsFor({
        kind: 'pet',
        occurredAt: AT,
        pet: { itemId: 12921, name: 'Pet snakeling' },
        source: { type: 'ACTIVITY', name: 'Zulrah' },
      }),
    ).toEqual([{ kind: 'BOSS', name: 'Zulrah' }]);
  });
});

describe('making emojis', () => {
  it('makes one per icon image the first time a post needs it, then reuses it', async () => {
    const { db, maker, made, rows } = setup();
    const sha = storeNamed(db, 'BOSS', 'Vorkath', 10);
    const first = await maker.forPost(kc('Vorkath'));
    const name = `${BRANDING.shortName}_vorkath_${sha.slice(0, 4)}`;
    expect(first.get(emojiKey({ kind: 'BOSS', name: 'Vorkath' }))).toBe(
      `<:${name}:200000000000000001>`,
    );
    expect(made.map((emoji) => emoji.name)).toEqual([name]);
    // Scaled up like the thumbnails, so it stays sharp.
    expect(made[0]?.png.length).toBeGreaterThan(0);
    expect(rows()).toEqual([
      { applicationId: APP, sha256: sha, emojiId: '200000000000000001', name, createdAt: AT },
    ]);
    const again = await maker.forPost(kc('vorkath'));
    expect([...again.values()]).toEqual([`<:${name}:200000000000000001>`]);
    expect(made).toHaveLength(1);
  });

  it('makes none without the icon, with emojis off, or before the bot knows its application', async () => {
    const off = setup();
    expect((await off.maker.forPost(kc('Vorkath'))).size).toBe(0);
    storeNamed(off.db, 'BOSS', 'Vorkath', 10);
    updateDiscordSettings(off.db, { emojis: false }, { actorUserId: null, now: START });
    expect((await off.maker.forPost(kc('Vorkath'))).size).toBe(0);
    const early = setup({ appId: null });
    storeNamed(early.db, 'BOSS', 'Vorkath', 10);
    expect((await early.maker.forPost(kc('Vorkath'))).size).toBe(0);
    expect([...off.made, ...early.made]).toEqual([]);
  });

  it('makes at most a few per post, and the rest next time', async () => {
    const { db, maker, made } = setup();
    const skills = ['ATTACK', 'DEFENCE', 'MAGIC', 'MINING', 'RANGED'];
    skills.forEach((skill, i) => storeNamed(db, 'SKILL', skill, i + 1));
    const payload: PostPayload = {
      kind: 'level_up',
      occurredAt: AT,
      levels: skills.map((skill) => ({ skill, level: 99 })),
    };
    expect((await maker.forPost(payload)).size).toBe(MAX_NEW_EMOJIS_PER_POST);
    expect((await maker.forPost(payload)).size).toBe(skills.length);
    expect(made).toHaveLength(skills.length);
  });

  it('tries a failed icon again only after an hour, and stops at Discord’s limit', async () => {
    const { db, maker, made, failures, warnings, setNow } = setup();
    storeNamed(db, 'BOSS', 'Vorkath', 10);
    failures.push(answered(429));
    expect((await maker.forPost(kc('Vorkath'))).size).toBe(0);
    expect(warnings).toEqual(['Discord bot could not make an emoji']);
    setNow(new Date(START.getTime() + EMOJI_RETRY_MS - 1));
    expect((await maker.forPost(kc('Vorkath'))).size).toBe(0);
    setNow(new Date(START.getTime() + EMOJI_RETRY_MS));
    expect((await maker.forPost(kc('Vorkath'))).size).toBe(1);

    storeNamed(db, 'BOSS', 'Zulrah', 20);
    db.insert(discordEmojis)
      .values(
        Array.from({ length: DISCORD_EMOJI_LIMIT - 1 }, (_, i) => ({
          applicationId: APP,
          sha256: `full-${String(i)}`,
          emojiId: String(i),
          name: `x${String(i)}`,
          createdAt: AT,
        })),
      )
      .run();
    expect((await maker.forPost(kc('Zulrah'))).size).toBe(0);
    expect(made).toHaveLength(1);
  });

  it('uses the largest coin icon the server has', async () => {
    const { db, maker, made } = setup();
    expect(COIN_ICON_ITEM_IDS.at(-1)).toBe(995);
    const png = Buffer.from(makeSolidPng(20, 20, [200, 200, 0, 255]));
    db.insert(itemIcons)
      .values({
        itemId: 995,
        png,
        sha256: createHash('sha256').update(png).digest('hex'),
        width: 20,
        height: 20,
        updatedAt: AT,
      })
      .run();
    const drop = {
      kind: 'valuable_drop',
      occurredAt: AT,
      source: { type: 'NPC', name: 'Vorkath' },
      killCount: null,
      items: [],
    } as unknown as PostPayload;
    expect([...(await maker.forPost(drop)).keys()]).toEqual(['COINS']);
    expect(made[0]?.name).toMatch(new RegExp(`^${BRANDING.shortName}_coins_`));
  });
});

describe('cleaning up emojis', () => {
  it('deletes the old emoji when an icon changes', async () => {
    const { db, maker, deleted, rows } = setup();
    storeNamed(db, 'BOSS', 'Vorkath', 10);
    await maker.forPost(kc('Vorkath'));
    const sha = storeNamed(db, 'BOSS', 'Vorkath', 99);
    await maker.cleanUp();
    expect(deleted).toEqual(['200000000000000001']);
    expect(rows()).toEqual([]);
    await maker.forPost(kc('Vorkath'));
    expect(rows().map((row) => row.sha256)).toEqual([sha]);
  });

  it('deletes all of them, a few at a time, when the admin turns emojis off', async () => {
    const { db, maker, deleted, rows, deleteFailures, warnings } = setup();
    const skills = ['ATTACK', 'DEFENCE', 'MAGIC', 'MINING', 'RANGED', 'SLAYER', 'AGILITY'];
    skills.forEach((skill, i) => storeNamed(db, 'SKILL', skill, i + 1));
    for (const skill of skills) {
      await maker.forPost({ kind: 'level_up', occurredAt: AT, levels: [{ skill, level: 99 }] });
    }
    await maker.cleanUp();
    expect(deleted).toEqual([]);
    updateDiscordSettings(db, { emojis: false }, { actorUserId: null, now: START });
    // One is already gone at Discord, one fails and stays for the next run.
    deleteFailures.push(answered(404), answered(500));
    await maker.cleanUp();
    expect(deleted).toHaveLength(EMOJI_DELETES_PER_RUN - 2);
    expect(rows()).toHaveLength(skills.length - EMOJI_DELETES_PER_RUN + 1);
    expect(warnings).toEqual(['Discord bot could not delete an emoji']);
    await maker.cleanUp();
    expect(rows()).toEqual([]);
  });

  it('forgets the emojis of another application (a new bot token)', async () => {
    const { db, maker, deleted, rows, setApp } = setup();
    storeNamed(db, 'BOSS', 'Vorkath', 10);
    await maker.forPost(kc('Vorkath'));
    setApp('999999999999999999');
    await maker.cleanUp();
    expect(deleted).toEqual([]);
    expect(rows()).toEqual([]);
  });
});

describe('emojis in posts', () => {
  const author = { osrsName: 'Zezima', discordUserId: null };
  const key = (icon: Parameters<typeof emojiKey>[0]) => emojiKey(icon);
  const images = (entries: [string, string][]): PostImages => ({
    icon: null,
    emojis: new Map(entries),
  });

  it('go before the skill, the boss and a drop’s value, in the description', () => {
    const vorkath = images([[key({ kind: 'BOSS', name: 'Vorkath' }), '<:v:1>']]);
    expect(kcPost(kc('Vorkath') as never, author, 'osrs', vorkath).embed.description).toBe(
      '<:v:1> Kill count milestone',
    );
    expect(
      pbPost(
        {
          kind: 'personal_best',
          occurredAt: AT,
          boss: 'Vorkath',
          seconds: 62.4,
          teamSize: null,
          killCount: 412,
        },
        author,
        'osrs',
        vorkath,
      ).embed.description,
    ).toBe('<:v:1> New personal best: **1:02.40** · KC 412');
    const skills = images([
      [key({ kind: 'SKILL', name: 'MINING' }), '<:m:2>'],
      [key({ kind: 'SKILL', name: 'ATTACK' }), '<:a:3>'],
    ]);
    const one = levelPost(
      { kind: 'level_up', occurredAt: AT, levels: [{ skill: 'MINING', level: 99 }] },
      author,
      'osrs',
      skills,
    );
    // Discord shows custom emojis in the description, not in the title.
    expect(one.embed.title).toBe('Level 99 Mining');
    expect(one.embed.description).toBe('<:m:2> Level milestone');
    const two = levelPost(
      {
        kind: 'level_up',
        occurredAt: AT,
        levels: [
          { skill: 'ATTACK', level: 70 },
          { skill: 'MINING', level: 99 },
        ],
      },
      author,
      'osrs',
      skills,
    );
    expect(two.embed.description).toBe('<:m:2> Level 99 Mining\n<:a:3> Level 70 Attack');
    expect(
      petPost(
        {
          kind: 'pet',
          occurredAt: AT,
          pet: { itemId: 12921, name: 'Pet snakeling' },
          source: { type: 'SKILL', name: 'MINING' },
        },
        author,
        'osrs',
        skills,
      ).embed.description,
    ).toBe('New pet while training <:m:2> Mining');
    const coins = images([['COINS', '<:c:4>']]);
    const drop = dropPost(
      {
        kind: 'valuable_drop',
        occurredAt: AT,
        source: { type: 'NPC', name: 'Vorkath' },
        killCount: 412,
        items: [{ itemId: 11286, name: 'Draconic visage', quantity: 1, gePrice: 2_850_000 }],
      } as never,
      author,
      'osrs',
      coins,
    );
    expect(drop.embed.description).toBe('<:c:4> **2.85M** from Vorkath · KC 412');
  });

  it('go before the top skills and bosses in the weekly summary', () => {
    const payload = {
      kind: 'weekly_shared',
      week: '2026-W50',
      start: AT,
      end: AT,
      firstDay: '2026-12-07',
      lastDay: '2026-12-13',
      players: 3,
      minPlayers: 3,
      totals: {
        playedSeconds: 3600,
        previousPlayedSeconds: null,
        xpGained: 1000,
        levelsGained: 0,
        topSkills: [{ skill: 'MINING', xp: 1000 }],
        lootValue: 0,
        bigDrops: 0,
        bestDrop: null,
        bossKills: 5,
        topBosses: [{ boss: 'Vorkath', kills: 5 }],
        pets: 0,
        clogItems: 0,
        quests: 0,
        diaryTiers: 0,
      },
    } satisfies WeeklySharedPayload;
    const post = weeklySharedPost(
      payload,
      new Map([
        [key({ kind: 'SKILL', name: 'MINING' }), '<:m:2>'],
        [key({ kind: 'BOSS', name: 'Vorkath' }), '<:v:1>'],
      ]),
    );
    const field = (name: string) => post.embed.fields?.find((f) => f.name === name)?.value;
    expect(field('Top skills')).toBe('<:m:2> Mining **1,000**');
    expect(field('Top bosses')).toBe('<:v:1> Vorkath **5**');
  });
});
