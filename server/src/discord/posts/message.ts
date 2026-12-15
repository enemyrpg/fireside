import { BRANDING, type DiscordPostNames } from '@fireside/shared';
import type { ChannelPost } from '../client.js';
import type { DropPostPayload } from './queue.js';

// What a post in Discord looks like (docs/discord.md). Built when it is sent,
// so it shows the account's current name.

/** Ember's accent (web/src/theme/themes.css), the color of every post. */
export const POST_COLOR = 0xf0803c;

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

export function authorText(author: PostAuthor, names: DiscordPostNames): string {
  const osrs = `**${escapeMarkdown(author.osrsName ?? 'An account')}**`;
  // Without a link there is nobody to mention: the OSRS name instead.
  if (author.discordUserId === null || names === 'osrs') return osrs;
  const mention = `<@${author.discordUserId}>`;
  return names === 'discord' ? mention : `${osrs} (${mention})`;
}

function sourceText(source: DropPostPayload['source'], killCount: number | null): string {
  // Loot from another player never has a name (docs/legal.md).
  const name = source.type === 'PLAYER' ? 'a player' : escapeMarkdown(source.name);
  return killCount === null
    ? `From ${name}`
    : `From ${name} (KC ${killCount.toLocaleString('en-US')})`;
}

/** The post for a valuable drop. `icon` is the PNG of the first item, when the server has it. */
export function dropPost(
  payload: DropPostPayload,
  author: PostAuthor,
  names: DiscordPostNames,
  icon: Buffer | null,
): ChannelPost {
  const shown = payload.items.slice(0, MAX_ITEMS);
  const lines = shown.map(
    (item) =>
      `**${escapeMarkdown(item.name)}** ×${item.quantity.toLocaleString('en-US')} · ${formatGp(item.quantity * item.gePrice)}`,
  );
  const more = payload.items.length - shown.length;
  if (more > 0) lines.push(`…and ${String(more)} more`);
  const first = payload.items[0];
  return {
    embed: {
      title: 'Valuable drop',
      description: [
        `${authorText(author, names)} received:`,
        ...lines,
        sourceText(payload.source, payload.killCount),
      ].join('\n'),
      color: POST_COLOR,
      timestamp: payload.occurredAt,
      footer: BRANDING.displayName,
    },
    ...(icon && first ? { image: { name: `item-${String(first.itemId)}.png`, png: icon } } : {}),
  };
}

/** The message "Send test message" posts. */
export function testPost(channelName: string): ChannelPost {
  return {
    embed: {
      title: 'Test message',
      description: `${BRANDING.displayName} can post in #${escapeMarkdown(channelName)}. Valuable drops will show up here.`,
      color: POST_COLOR,
      footer: BRANDING.displayName,
    },
  };
}
