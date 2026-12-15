# 0026. Skill, boss and coin icons as Discord emojis

- **Date:** 2026-12-15
- **Status:** Accepted

## Context

The optional Discord bot ([docs/discord.md](../discord.md)) attaches an icon
to each post it makes. Discord can only show an image inside a line of text
as a custom emoji, and a custom emoji must be uploaded to Discord first: it
is a lasting copy there, not an attachment to one post. The icons are
Jagex's graphics, which Fireside only gets from the user's own client
([ADR 0015](0015-icons-from-the-users-client.md)).

## Decision

- **Only skill, boss and raid icons, and one coin icon.** The bot shows the
  skill before a level, the boss or raid before a kill count or personal
  best, and coins before a drop's value. Never other item icons.
- **Only icons the server already has.** They come from the plugin's uploads,
  as everywhere else: never from the OSRS Wiki or Jagex, and never in the
  repo, fixtures, seed data or the Docker image. For coins the bot uses the
  largest stack the server has an icon for.
- **On the admin's own application.** The bot makes the emojis on its own
  Discord application (application emojis), the first time a post needs one,
  at most 3 per post, and at most Discord's 2,000. One per icon image: when an
  icon changes, the old emoji is deleted. A post never waits for an emoji.
- **On by default, and easy to remove.** **Settings → Discord** has a switch.
  Turning it off deletes every emoji the bot made.

## Consequences

- Discord keeps a copy of these icons for as long as the emojis exist. Only
  the bot can use them, in the admin's own Discord server. They hold no data
  about a player.
- `discord_emojis` stores which emoji belongs to which icon. It is not derived
  from events, and `rebuild` leaves it alone. A new bot token is a new
  application: the old rows are forgotten, and the old emojis stay with the
  old application until the admin deletes them there.
