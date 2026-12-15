import { normalizeBossName } from '@fireside/shared';

// How a post finds the emoji for one of its icons (emojis.ts makes them).

/** An icon a post can show as an emoji. */
export type EmojiIcon =
  { kind: 'SKILL'; name: string } | { kind: 'BOSS'; name: string } | { kind: 'COINS' };

/** The key a post uses to find an icon's emoji (`SKILL:MINING`, `BOSS:vorkath`, `COINS`). */
export function emojiKey(icon: EmojiIcon): string {
  switch (icon.kind) {
    case 'SKILL':
      return `SKILL:${icon.name}`;
    case 'BOSS':
      return `BOSS:${normalizeBossName(icon.name)}`;
    case 'COINS':
      return 'COINS';
  }
}

/** Emojis by `emojiKey`, as Discord writes them in a message: `<:name:id>`. */
export type PostEmojis = ReadonlyMap<string, string>;

/** The emoji for an icon followed by a space, or nothing without one. */
export function emojiBefore(emojis: PostEmojis | undefined, icon: EmojiIcon): string {
  const emoji = emojis?.get(emojiKey(icon));
  return emoji === undefined ? '' : `${emoji} `;
}
