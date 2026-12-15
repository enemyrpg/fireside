# 0025. Discord posts only with consent per account

- **Date:** 2026-12-15
- **Status:** Accepted

## Context

Users on one Fireside instance are kept apart: nobody sees another user's
game data, admins included (see [ADR 0006](0006-no-data-about-other-players.md)
and "Users and ownership" in [architecture.md](../architecture.md#users-and-ownership)). The
optional Discord bot ([docs/discord.md](../discord.md)) can post valuable
drops in the instance's Discord server, where everyone in the channel sees
them. That shows one user's data to others, which nothing else in Fireside
does.

## Decision

- **Each user chooses, per OSRS account.** "Post my achievements in Discord"
  in Settings → Profile is off for every account until its user turns it on.
  Admins can't turn it on for anyone. Turning it off stops posts that are
  still waiting.
- **The admin chooses where and what.** Routes (a channel and a minimum value)
  and the name shown in posts (the OSRS name by default, a Discord mention
  only if the admin picks it) are instance settings. A user only says yes or
  no.
- **Only new events are posted.** A post is queued only when a new event is
  stored, in the same transaction, never by `rebuild`, `reprocess`, startup
  projection or a recompute. Drops older than 6 hours when they arrive are
  skipped unless the admin turns that off. The outbox holds one row per
  event and route, so nothing is posted twice.
- **Never about other players.** Loot from another player is shown as
  "a player", as everywhere else.

## Consequences

- The outbox (`discord_outbox`) and the choices (`discord_account_posts`) are
  stored data, not derived: `rebuild` leaves them alone, and deleting a user
  deletes them.
- Posts already in Discord stay there when a user turns posts off or is
  deleted. The Profile text and the instance text say so.
- Later post types (pets, levels, weekly summaries) follow the same rule: the
  account's consent first, then the admin's routes.
