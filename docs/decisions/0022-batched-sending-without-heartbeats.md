# 0022. Batched sending without heartbeats

- **Date:** 2026-12-11
- **Status:** Accepted

## Context

The plugin is waiting for review on the RuneLite Plugin Hub
(runelite/plugin-hub#20957). Until now it sent a `session.heartbeat` every
minute (map region, world, world types, idle), sent its queue every 30
seconds or at 50 events, sent the bank with inventory and equipment when the
bank closed (at most every 15 minutes), and uploaded item icons by default.

On 2 December 2026 RuneLite's list of rejected features changed from
"Plugins which expose player information over HTTP" to "Plugins which expose
significant amounts of player information or export it with excessive
frequency", and the maintainers said they now enforce it more strictly, to
stop anything that could be used for botting (runelite/plugin-hub#21728).
On 8 December 2026 runelite/plugin-hub#19820, an opt-in tracker of the same
kind as Fireside, was rejected under that rule. A minute-by-minute stream of
location, world and activity is exactly what the rule is about.

Fireside doesn't need it: the dashboard is for looking back, and is rarely
open while playing (the raid split tracker is the exception, and it only
needs the drop once the raid is over).

## Decision

- **No heartbeat and no location.** The plugin never sends the map region.
  World and world types are sent once per session, in `session.start` (at
  login and on a world hop).
- **Sessions are summed up by the plugin.** Just before `session.end` it
  sends a `session.summary` with start, end, active and AFK seconds. A local
  checkpoint file (written every minute, never sent) lets it send a
  recovered summary and `session.end` (`crashed`) after a crash.
- **Sending in syncs:** at login, at logout, on "Sync now", at the end of a
  raid with a purple, and otherwise at most every 60 minutes from the last
  successful sync. No sending on queue size or settings changes.
- **Bank** (with potion storage, inventory and equipment) at logout, and on a
  world hop at most once an hour per account, only if it changed.
  Inventory and equipment are optional in the contract, so they can be
  dropped later without a new major version.
- **Item icon upload is off by default**, and runs only right after a sync.
- **https** to any server not on the same computer; plain `http` only to
  `localhost`, `127.0.0.1` and `::1`.
- **The server keeps accepting** `session.heartbeat` at ingest and on
  rebuild, forever, so stored events and older plugins keep working
  (`server/src/projections/sessions.ts` handles both kinds of session).
- **Online** is an open session whose start has arrived, and an ingest from
  the account less than 75 minutes ago (`ONLINE_LIMIT_MS` and `isOnline` in
  `shared/src/sessions.ts`). A session without heartbeats that never ends is
  closed provisionally after 24 hours (`server/src/jobs/session-timeout.ts`),
  and a late summary or `session.end` replaces that.

Contract 1.44.0 has the fields for this, the plugin from 0.2.0 sends this
way. Details: [data-collected.md](../data-collected.md#how-often) and
"Sessions" in [architecture.md](../architecture.md#sessions).

## Consequences

- Data arrives up to an hour after it happened. An open session counts no
  play time until it is synced, and the dashboard shows "Not synced yet" or
  "Last synced" instead of live numbers.
- A killed client stays Online for up to 75 minutes, until the limit passes.
- The sessions projection has two kinds of session for good: legacy sessions
  with heartbeats, and summary sessions. The Locations card only has data
  from legacy sessions.
- Play time per hour is spread over the session's span minus AFK periods,
  not measured per minute.
- The ingest rate limit (120 requests a minute per key) is far above what a
  syncing plugin needs; it stays for backlogs, several clients per key and
  older plugins.
- The warning in the Plugin Hub manifest lists what is sent. Once approved it
  can be made narrower but never wider, so new kinds of data must already be
  in it.
- If a reviewer asks for less (for example no inventory and equipment, or XP
  only at login and logout), the plugin can drop it without a contract
  change.
