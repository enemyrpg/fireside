import {
  BRANDING,
  DISCORD_WEEKLY_DROP_VALUE,
  diaryRegionName,
  type DiscordPostNames,
} from '@fireside/shared';
import type { ChannelPost } from '../client.js';
import { banner } from './banner.js';
import { emojiBefore, type PostEmojis } from './emoji-keys.js';
import { scaleIcon } from './icon-scale.js';
import type { MilestonesPayload, PostContent } from './milestones.js';
import {
  isPurpleFrom,
  type DiaryPostPayload,
  type DropPostPayload,
  type KcPostPayload,
  type LevelPostPayload,
  type PbPostPayload,
  type PetPostPayload,
  type QuestPostPayload,
} from './queue.js';
import type { WeeklyAccountPayload, WeeklySharedPayload, WeeklyTotals } from './weekly.js';

// What a post in Discord looks like (docs/discord.md). Built when it is sent,
// so it shows the account's current name.

/** Ember's accent (web/src/theme/themes.css), the color of every post. */
export const POST_COLOR = 0xf0803c;

/** A raid's unique drop is purple in game, so its post is too. */
export const PURPLE_COLOR = 0xa24ce0;

/** At most this many items are listed in one post. */
const MAX_ITEMS = 10;

/** Discord refuses a longer description. */
const MAX_DESCRIPTION = 4096;

/** Keeps a name from being read as Discord markdown or a mention. */
export function escapeMarkdown(text: string): string {
  return text.replace(/[\\*_~`|<>@#[\]:]/g, (char) => `\\${char}`);
}

/**
 * GP as in the dashboard's cards: whole below 10,000, then K, M and B, with
 * trailing zeros dropped (`8,866`, `26.7K`, `12.08M`, `333.1M`, `2.13B`).
 */
export function formatGp(value: number): string {
  if (value < 10_000) return value.toLocaleString('en-US');
  const units = [
    { size: 1e3, suffix: 'K' },
    { size: 1e6, suffix: 'M' },
    { size: 1e9, suffix: 'B' },
  ] as const;
  let index = value >= 1e9 ? 2 : value >= 1e6 ? 1 : 0;
  for (;;) {
    const unit = units[index] ?? units[2];
    const scaled = value / unit.size;
    const decimals =
      unit.suffix === 'B' ? 2 : unit.suffix === 'M' ? (scaled < 100 ? 2 : 1) : scaled < 100 ? 1 : 0;
    const factor = 10 ** decimals;
    const rounded = Math.round(scaled * factor) / factor;
    if (rounded >= 1000 && index < units.length - 1) {
      index++;
      continue;
    }
    return `${String(rounded)}${unit.suffix}`;
  }
}

/** Who the post is about, as the admin chose (`postNames`). */
export interface PostAuthor {
  /** The OSRS account's current name, or `null` before it is known. */
  osrsName: string | null;
  /** The linked Discord user's ID, or `null` without a link. */
  discordUserId: string | null;
}

/**
 * The name for the embed's author line and the mention for its description:
 * an author line shows plain text only and can't hold a mention.
 */
export function postPeople(
  author: PostAuthor,
  names: DiscordPostNames,
): { name: string | null; mention: string | null } {
  const name = author.osrsName ?? 'An account';
  // Without a link there is nobody to mention: the OSRS name instead.
  if (author.discordUserId === null || names === 'osrs') return { name, mention: null };
  const mention = `<@${author.discordUserId}>`;
  return names === 'discord' ? { name: null, mention } : { name, mention };
}

type PostItem = DropPostPayload['items'][number];

const itemValue = (item: PostItem) => item.quantity * item.gePrice;

function itemLabel(item: PostItem): string {
  const name = escapeMarkdown(item.name);
  return item.quantity > 1 ? `${name} ×${item.quantity.toLocaleString('en-US')}` : name;
}

const count = (value: number) => value.toLocaleString('en-US');

/** Where the drop came from, with its kill count: "Vorkath · KC 412". */
function sourceLabel(payload: DropPostPayload): string {
  // Loot from another player never has a name (docs/legal.md).
  const name = payload.source.type === 'PLAYER' ? 'a player' : payload.source.name;
  return payload.killCount === null ? name : `${name} · KC ${count(payload.killCount)}`;
}

function sourceText(payload: DropPostPayload, purple: boolean, inFooter: boolean): string {
  if (inFooter) return purple ? 'raid purple' : '';
  const from = `${purple ? 'raid purple from' : 'from'} ${escapeMarkdown(sourceLabel(payload))}`;
  return from;
}

/** The images a post can show, when the server has them. */
export interface PostImages {
  /** The thumbnail: the item, skill or boss. */
  icon: Buffer | null;
  /**
   * A drop's boss, next to its name in the footer. On trial: without it, the
   * source stays in the description (remove this and `bossFooter` to drop it).
   */
  footerIcon?: Buffer | null;
  /** Emojis for the post's skill, boss and coin icons (emojis.ts). */
  emojis?: PostEmojis;
}

/** A drop's source as the footer, with the boss's icon. */
function bossFooter(payload: DropPostPayload, footerIcon: Buffer): Partial<ChannelPost> {
  return {
    footer: { text: sourceLabel(payload) },
    footerImage: { name: 'source.png', png: footerIcon },
  };
}

function thumbnail(name: string, icon: Buffer | null): Partial<ChannelPost> {
  return icon ? { image: { name, png: scaleIcon(icon) } } : {};
}

/** The author line and the mention line every post starts with. */
function start(author: PostAuthor, names: DiscordPostNames) {
  const people = postPeople(author, names);
  return {
    author: people.name === null ? {} : { author: people.name },
    lines: people.mention === null ? [] : [people.mention],
  };
}

/** "Title + 2 more" when a post lists several things. */
function titleOf(labels: readonly string[], fallback: string): string {
  const [first] = labels;
  if (first === undefined) return fallback;
  return labels.length > 1 ? `${first} + ${String(labels.length - 1)} more` : first;
}

/** A list in a post, at most `MAX_ITEMS` lines. */
function listLines(labels: readonly string[]): string[] {
  const shown = labels.slice(0, MAX_ITEMS);
  const more = labels.length - shown.length;
  return more > 0 ? [...shown, `…and ${String(more)} more`] : shown;
}

/** RuneLite's `Skill` name as in the game: `RUNECRAFT` → `Runecraft`. */
export function skillLabel(skill: string): string {
  return skill
    .toLowerCase()
    .split('_')
    .filter((word) => word !== '')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/** A time as the game shows it: `1:02.40`, `45`-second `0:45`, `1:02:03`. */
export function formatDuration(seconds: number): string {
  const whole = Math.floor(seconds);
  const fraction = seconds - whole;
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  const tail = fraction > 0 ? `.${pad(Math.round(fraction * 100) % 100)}` : '';
  const clock =
    hours > 0 ? `${String(hours)}:${pad(minutes)}:${pad(secs)}` : `${String(minutes)}:${pad(secs)}`;
  return `${clock}${tail}`;
}

/**
 * The post for a valuable drop or a raid purple. `icon` is the PNG of the
 * first (most valuable) item, when the server has it.
 *
 * One item: the account in the author line, the item as the title, then
 * "**2.85M** from Vorkath · KC 412". Several: "Item + 2 more" as the title,
 * a line per item and the total. A raid purple is purple. With the boss's
 * icon, the source moves to the footer, next to it.
 */
export function dropPost(
  payload: DropPostPayload,
  author: PostAuthor,
  names: DiscordPostNames,
  { icon, footerIcon = null, emojis }: PostImages,
): ChannelPost {
  const { items } = payload;
  const coins = emojiBefore(emojis, { kind: 'COINS' });
  const first = items[0];
  const purple =
    payload.kind === 'raid_purple' ||
    items.some((item) => isPurpleFrom(payload.source, item.itemId));
  const inFooter = footerIcon !== null;
  const source = sourceText(payload, purple, inFooter);
  const { author: authorLine, lines } = start(author, names);
  if (items.length === 1 && first) {
    lines.push(`${coins}**${formatGp(itemValue(first))}**${source === '' ? '' : ` ${source}`}`);
  } else {
    lines.push(
      ...listLines(items.map((item) => `${itemLabel(item)} · **${formatGp(itemValue(item))}**`)),
    );
    const total = items.reduce((sum, item) => sum + itemValue(item), 0);
    lines.push(`${coins}**${formatGp(total)}** in total${source === '' ? '' : `, ${source}`}`);
  }
  return {
    embed: {
      ...authorLine,
      title: titleOf(items.map(itemLabel), 'Valuable drop'),
      description: lines.join('\n'),
      color: purple ? PURPLE_COLOR : POST_COLOR,
      timestamp: payload.occurredAt,
    },
    ...(first ? thumbnail(`item-${String(first.itemId)}.png`, icon) : {}),
    ...(footerIcon ? bossFooter(payload, footerIcon) : {}),
  };
}

/** A new pet: the pet as the title, where it came from below. */
export function petPost(
  payload: PetPostPayload,
  author: PostAuthor,
  names: DiscordPostNames,
  { icon, emojis }: PostImages,
): ChannelPost {
  const { author: authorLine, lines } = start(author, names);
  const { source } = payload;
  lines.push(
    source === null
      ? 'New pet'
      : source.type === 'SKILL'
        ? `New pet while training ${emojiBefore(emojis, { kind: 'SKILL', name: source.name })}${skillLabel(source.name)}`
        : `New pet from ${emojiBefore(emojis, { kind: 'BOSS', name: source.name })}${escapeMarkdown(source.name)}`,
  );
  return {
    embed: {
      ...authorLine,
      title: payload.pet ? escapeMarkdown(payload.pet.name) : 'New pet',
      description: lines.join('\n'),
      color: POST_COLOR,
      timestamp: payload.occurredAt,
    },
    ...(payload.pet ? thumbnail(`item-${String(payload.pet.itemId)}.png`, icon) : {}),
  };
}

/** The level milestones of one snapshot, the highest first. */
export function sortedLevels(
  payload: Pick<LevelPostPayload, 'levels'>,
): LevelPostPayload['levels'] {
  return [...payload.levels].sort((a, b) => b.level - a.level || a.skill.localeCompare(b.skill));
}

/** "Level 99 Mining", and a line per skill when several reached a milestone at once. */
export function levelPost(
  payload: LevelPostPayload,
  author: PostAuthor,
  names: DiscordPostNames,
  { icon, emojis }: PostImages,
): ChannelPost {
  const { author: authorLine, lines } = start(author, names);
  const sorted = sortedLevels(payload);
  const levels = sorted.map(
    ({ skill, level }) => `Level ${String(level)} ${escapeMarkdown(skillLabel(skill))}`,
  );
  // Discord shows custom emojis in the description, not in the title.
  const skillEmoji = (skill: string | undefined) =>
    skill === undefined ? '' : emojiBefore(emojis, { kind: 'SKILL', name: skill });
  lines.push(
    ...(levels.length > 1
      ? listLines(levels.map((label, i) => `${skillEmoji(sorted[i]?.skill)}${label}`))
      : [`${skillEmoji(sorted[0]?.skill)}Level milestone`]),
  );
  return {
    embed: {
      ...authorLine,
      title: titleOf(levels, 'Level milestone'),
      description: lines.join('\n'),
      color: POST_COLOR,
      timestamp: payload.occurredAt,
    },
    ...thumbnail('skill.png', icon),
  };
}

/** "1,000 Vorkath kills". */
export function kcPost(
  payload: KcPostPayload,
  author: PostAuthor,
  names: DiscordPostNames,
  { icon, emojis }: PostImages,
): ChannelPost {
  const { author: authorLine, lines } = start(author, names);
  lines.push(`${emojiBefore(emojis, { kind: 'BOSS', name: payload.boss })}Kill count milestone`);
  return {
    embed: {
      ...authorLine,
      title: `${count(payload.killCount)} ${escapeMarkdown(payload.boss)} kills`,
      description: lines.join('\n'),
      color: POST_COLOR,
      timestamp: payload.occurredAt,
    },
    ...thumbnail('boss.png', icon),
  };
}

/** "**1:02.40** · team of 2 · KC 413". */
function pbLabel({ seconds, teamSize, killCount }: PbPostPayload): string {
  const team = teamSize === null || teamSize === 1 ? '' : ` · team of ${String(teamSize)}`;
  return `**${formatDuration(seconds)}**${team} · KC ${count(killCount)}`;
}

/** The boss as the title, then "New personal best: **1:02.40**". */
export function pbPost(
  payload: PbPostPayload,
  author: PostAuthor,
  names: DiscordPostNames,
  { icon, emojis }: PostImages,
): ChannelPost {
  const { author: authorLine, lines } = start(author, names);
  lines.push(
    `${emojiBefore(emojis, { kind: 'BOSS', name: payload.boss })}New personal best: ${pbLabel(payload)}`,
  );
  return {
    embed: {
      ...authorLine,
      title: escapeMarkdown(payload.boss),
      description: lines.join('\n'),
      color: POST_COLOR,
      timestamp: payload.occurredAt,
    },
    ...thumbnail('boss.png', icon),
  };
}

/** The quest as the title, or a list when several were completed at once. */
export function questPost(
  payload: QuestPostPayload,
  author: PostAuthor,
  names: DiscordPostNames,
): ChannelPost {
  const { author: authorLine, lines } = start(author, names);
  const quests = payload.quests.map(escapeMarkdown);
  lines.push(...(quests.length > 1 ? listLines(quests) : ['Quest complete']));
  return {
    embed: {
      ...authorLine,
      title: titleOf(quests, 'Quest complete'),
      description: lines.join('\n'),
      color: POST_COLOR,
      timestamp: payload.occurredAt,
    },
  };
}

function diaryLabel({ region, tier }: DiaryPostPayload['diaries'][number]): string {
  return `${escapeMarkdown(diaryRegionName(region))} ${skillLabel(tier)} Diary`;
}

/** "Varrock Hard Diary", or a list when several tiers were completed at once. */
export function diaryPost(
  payload: DiaryPostPayload,
  author: PostAuthor,
  names: DiscordPostNames,
): ChannelPost {
  const { author: authorLine, lines } = start(author, names);
  const diaries = payload.diaries.map(diaryLabel);
  lines.push(...(diaries.length > 1 ? listLines(diaries) : ['Achievement diary complete']));
  return {
    embed: {
      ...authorLine,
      title: titleOf(diaries, 'Achievement diary complete'),
      description: lines.join('\n'),
      color: POST_COLOR,
      timestamp: payload.occurredAt,
    },
  };
}

/** Whole lines, as many as Discord accepts in a description. */
function fitDescription(lines: readonly string[]): string {
  const end = '\n…';
  const text = lines.join('\n');
  if (text.length <= MAX_DESCRIPTION) return text;
  const cut = text.lastIndexOf('\n', MAX_DESCRIPTION - end.length);
  return `${text.slice(0, Math.max(cut, 0))}${end}`;
}

/**
 * Several kinds of milestones from one sync: how many as the title, then a
 * heading per kind with a line for each. No thumbnail, since no one icon
 * stands for all of them.
 */
export function milestonesPost(
  payload: MilestonesPayload,
  author: PostAuthor,
  names: DiscordPostNames,
  { emojis }: PostImages,
): ChannelPost {
  const { author: authorLine, lines } = start(author, names);
  const boss = (name: string) =>
    `${emojiBefore(emojis, { kind: 'BOSS', name })}${escapeMarkdown(name)}`;
  const sections: [string, string[]][] = [
    ['Personal bests', payload.personalBests.map((pb) => `${boss(pb.boss)} ${pbLabel(pb)}`)],
    [
      'Kill counts',
      payload.killCounts.map((kc) => `${boss(kc.boss)} **${count(kc.killCount)}** kills`),
    ],
    [
      'Levels',
      sortedLevels(payload).map(
        ({ skill, level }) =>
          `${emojiBefore(emojis, { kind: 'SKILL', name: skill })}${escapeMarkdown(skillLabel(skill))} **${String(level)}**`,
      ),
    ],
    ['Quests', payload.quests.map(escapeMarkdown)],
    ['Achievement diaries', payload.diaries.map(diaryLabel)],
  ];
  let total = 0;
  for (const [heading, labels] of sections) {
    if (labels.length === 0) continue;
    total += labels.length;
    if (lines.length > 0) lines.push('');
    lines.push(`**${heading}**`, ...listLines(labels));
  }
  return {
    embed: {
      ...authorLine,
      title: `${count(total)} new milestones`,
      description: fitDescription(lines),
      color: POST_COLOR,
      timestamp: payload.occurredAt,
    },
  };
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/** `2026-12-07`, `2026-12-13` → `7–13 Dec`; across months `30 Nov – 6 Dec`. */
export function dayRange(first: string, last: string): string {
  const [, fm = 1, fd = 1] = first.split('-').map(Number);
  const [, lm = 1, ld = 1] = last.split('-').map(Number);
  const month = (m: number) => MONTHS[m - 1] ?? '';
  return fm === lm
    ? `${String(fd)}–${String(ld)} ${month(lm)}`
    : `${String(fd)} ${month(fm)} – ${String(ld)} ${month(lm)}`;
}

/** Play time as `62h 10m`, or `45m` under an hour. */
export function formatHours(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${String(hours)}h ${String(minutes % 60)}m` : `${String(minutes)}m`;
}

/** `1 pet`, `2 pets`. */
function plural(value: number, one: string, many: string): string {
  return `**${count(value)}** ${value === 1 ? one : many}`;
}

/** `+12%` / `−8%` against the week before, or `null` without a week before to compare. */
export function weekChange(now: number, before: number | null): string | null {
  if (before === null || before <= 0) return null;
  const percent = Math.round(((now - before) / before) * 100);
  return percent >= 0 ? `▲ ${String(percent)}%` : `▼ ${String(-percent)}%`;
}

/**
 * A week's numbers as a grid in rows of three, then the top skills and
 * bosses and the best drop.
 */
function weeklyFields(totals: WeeklyTotals, emojis?: PostEmojis): EmbedFields {
  const fields: EmbedFields = [];
  const stat = (name: string, value: string) => {
    fields.push({ name, value, inline: true });
  };
  stat('XP gained', `**${formatGp(totals.xpGained)}**`);
  stat('Levels gained', `**${count(totals.levelsGained)}**`);
  stat('Boss kills', `**${count(totals.bossKills)}**`);
  stat('Loot value', `**${formatGp(totals.lootValue)}**`);
  stat(`Drops ≥ ${formatGp(DISCORD_WEEKLY_DROP_VALUE)}`, `**${count(totals.bigDrops)}**`);
  // New pets, collection log items, quests and diary tiers are rare in a
  // week, so each shows only when there is one; Discord fills the rows of
  // three with what is left.
  const rare: [string, number][] = [
    ['Pets', totals.pets],
    ['Collection log', totals.clogItems],
    ['Quests', totals.quests],
    ['Diary tiers', totals.diaryTiers],
  ];
  for (const [name, value] of rare) {
    if (value > 0) stat(name, `**${count(value)}**`);
  }
  if (totals.topSkills.length > 0) {
    fields.push({
      name: 'Top skills',
      value: totals.topSkills
        .map(
          ({ skill, xp }) =>
            `${emojiBefore(emojis, { kind: 'SKILL', name: skill })}${skillLabel(skill)} **${formatGp(xp)}**`,
        )
        .join(' · '),
    });
  }
  if (totals.topBosses.length > 0) {
    fields.push({
      name: 'Top bosses',
      value: totals.topBosses
        .map(
          ({ boss, kills }) =>
            `${emojiBefore(emojis, { kind: 'BOSS', name: boss })}${escapeMarkdown(boss)} **${count(kills)}**`,
        )
        .join(' · '),
    });
  }
  const best = totals.bestDrop;
  if (best) {
    const name =
      best.quantity > 1
        ? `${escapeMarkdown(best.name)} ×${count(best.quantity)}`
        : escapeMarkdown(best.name);
    fields.push({
      name: 'Best drop of the week',
      value: `${name} · **${formatGp(best.geValue)}**`,
    });
  }
  return fields;
}

type EmbedFields = NonNullable<ChannelPost['embed']['fields']>;

/**
 * Last week's total for everyone with posts on, as a grid of numbers in
 * rows of three. Never a name, a mention
 * or a number per player (docs/discord.md).
 */
export function weeklySharedPost(payload: WeeklySharedPayload, emojis?: PostEmojis): ChannelPost {
  const { totals } = payload;
  const week = String(Number(payload.week.slice(6)));
  const players = plural(payload.players, 'player', 'players');
  const lines = [
    totals && totals.playedSeconds > 0
      ? `${players} played **${formatHours(totals.playedSeconds)}** together`
      : `${players} with posts on, together`,
  ];
  if (totals) {
    const change = weekChange(totals.playedSeconds, totals.previousPlayedSeconds);
    if (change !== null) lines.push(`${change} play time vs the week before`);
  }
  const fields = totals ? weeklyFields(totals, emojis) : [];
  return {
    embed: {
      author: 'Weekly summary',
      title: `Week ${week} · ${dayRange(payload.firstDay, payload.lastDay)}`,
      description: lines.join('\n'),
      color: POST_COLOR,
      ...(fields.length > 0 ? { fields } : {}),
    },
    footer: { text: `${BRANDING.displayName} · no names, only totals` },
    banner: { name: 'weekly.png', png: banner(POST_COLOR) },
  };
}

/**
 * An account's own last week: its name as in other posts, its play time
 * against the week before, and the same grid as the shared summary.
 */
export function weeklyAccountPost(
  payload: WeeklyAccountPayload,
  author: PostAuthor,
  names: DiscordPostNames,
  emojis?: PostEmojis,
): ChannelPost {
  const { totals } = payload;
  const week = String(Number(payload.week.slice(6)));
  const { author: authorLine, lines } = start(author, names);
  if (totals) {
    lines.push(
      totals.playedSeconds > 0
        ? `Played **${formatHours(totals.playedSeconds)}**`
        : 'Last week in numbers',
    );
    const change = weekChange(totals.playedSeconds, totals.previousPlayedSeconds);
    if (change !== null) lines.push(`${change} play time vs the week before`);
  }
  const fields = totals ? weeklyFields(totals, emojis) : [];
  return {
    embed: {
      ...authorLine,
      title: `Week ${week} · ${dayRange(payload.firstDay, payload.lastDay)}`,
      description: lines.join('\n'),
      color: POST_COLOR,
      ...(fields.length > 0 ? { fields } : {}),
    },
    footer: { text: `${BRANDING.displayName} · weekly summary` },
    banner: { name: 'weekly.png', png: banner(POST_COLOR) },
  };
}

/** The post for a payload in the outbox, or for several milestones together. */
export function buildPost(
  payload: PostContent,
  author: PostAuthor,
  names: DiscordPostNames,
  images: PostImages,
): ChannelPost {
  switch (payload.kind) {
    case 'valuable_drop':
    case 'raid_purple':
      return dropPost(payload, author, names, images);
    case 'pet':
      return petPost(payload, author, names, images);
    case 'level_up':
      return levelPost(payload, author, names, images);
    case 'kc_milestone':
      return kcPost(payload, author, names, images);
    case 'personal_best':
      return pbPost(payload, author, names, images);
    case 'quest':
      return questPost(payload, author, names);
    case 'diary':
      return diaryPost(payload, author, names);
    case 'milestones':
      return milestonesPost(payload, author, names, images);
    case 'weekly_shared':
      return weeklySharedPost(payload, images.emojis);
    case 'weekly_account':
      return weeklyAccountPost(payload, author, names, images.emojis);
  }
}

/** The message "Send test message" posts. */
export function testPost(channelName: string): ChannelPost {
  return {
    embed: {
      title: 'Test message',
      description: `${BRANDING.displayName} can post in #${escapeMarkdown(channelName)}. Posts will show up here.`,
      color: POST_COLOR,
    },
  };
}
