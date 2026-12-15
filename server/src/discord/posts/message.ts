import {
  BRANDING,
  isRaidPurple,
  normalizeBossName,
  raidOf,
  type DiscordPostNames,
} from '@fireside/shared';
import type { ChannelPost } from '../client.js';
import { scaleIcon } from './icon-scale.js';
import type { DropPostPayload } from './queue.js';

// What a post in Discord looks like (docs/discord.md). Built when it is sent,
// so it shows the account's current name.

/** Ember's accent (web/src/theme/themes.css), the color of every post. */
export const POST_COLOR = 0xf0803c;

/** A raid's unique drop is purple in game, so its post is too. */
export const PURPLE_COLOR = 0xa24ce0;

/** At most this many items are listed in one post. */
const MAX_ITEMS = 10;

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

/** True when an item is a unique ("purple") of the raid the loot came from. */
function isPurple(source: DropPostPayload['source'], item: PostItem): boolean {
  if (source.name === null) return false;
  const raid = raidOf(normalizeBossName(source.name));
  return raid !== undefined && isRaidPurple(raid, item.itemId);
}

function sourceText(payload: DropPostPayload, purple: boolean): string {
  // Loot from another player never has a name (docs/legal.md).
  const name = payload.source.type === 'PLAYER' ? 'a player' : escapeMarkdown(payload.source.name);
  const from = `${purple ? 'raid purple from' : 'from'} ${name}`;
  return payload.killCount === null
    ? from
    : `${from} · KC ${payload.killCount.toLocaleString('en-US')}`;
}

/**
 * The post for a valuable drop. `icon` is the PNG of the first (most
 * valuable) item, when the server has it.
 *
 * One item: the account in the author line, the item as the title, then
 * "**2.85M** from Vorkath · KC 412". Several: "Item + 2 more" as the title,
 * a line per item and the total. A raid purple is purple.
 */
export function dropPost(
  payload: DropPostPayload,
  author: PostAuthor,
  names: DiscordPostNames,
  icon: Buffer | null,
): ChannelPost {
  const { items } = payload;
  const first = items[0];
  const purple = items.some((item) => isPurple(payload.source, item));
  const people = postPeople(author, names);
  const lines: string[] = people.mention === null ? [] : [people.mention];
  if (items.length === 1 && first) {
    lines.push(`**${formatGp(itemValue(first))}** ${sourceText(payload, purple)}`);
  } else {
    const shown = items.slice(0, MAX_ITEMS);
    lines.push(...shown.map((item) => `${itemLabel(item)} · **${formatGp(itemValue(item))}**`));
    const more = items.length - shown.length;
    if (more > 0) lines.push(`…and ${String(more)} more`);
    const total = items.reduce((sum, item) => sum + itemValue(item), 0);
    lines.push(`**${formatGp(total)}** in total, ${sourceText(payload, purple)}`);
  }
  const title = first
    ? items.length > 1
      ? `${itemLabel(first)} + ${String(items.length - 1)} more`
      : itemLabel(first)
    : 'Valuable drop';
  return {
    embed: {
      ...(people.name === null ? {} : { author: people.name }),
      title,
      description: lines.join('\n'),
      color: purple ? PURPLE_COLOR : POST_COLOR,
      timestamp: payload.occurredAt,
    },
    ...(icon && first
      ? { image: { name: `item-${String(first.itemId)}.png`, png: scaleIcon(icon) } }
      : {}),
  };
}

/** The message "Send test message" posts. */
export function testPost(channelName: string): ChannelPost {
  return {
    embed: {
      title: 'Test message',
      description: `${BRANDING.displayName} can post in #${escapeMarkdown(channelName)}. Valuable drops will show up here.`,
      color: POST_COLOR,
    },
  };
}
