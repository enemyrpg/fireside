# Architecture

How Fireside is put together: what runs where, how data flows from the game
to the dashboard, and the rules that keep it correct. For running it, see
[self-hosting.md](self-hosting.md). For the API, see [api.md](api.md). The
reasons behind the larger choices are in [decisions/](decisions/README.md).

## Contents

- [Overview](#overview)
- [Packages](#packages)
- [Users and ownership](#users-and-ownership)
- [From the plugin to the database](#from-the-plugin-to-the-database)
- [Raw events and projections](#raw-events-and-projections)
- [Rebuild](#rebuild)
- [Raid split choices](#raid-split-choices)
- [Sessions](#sessions)
- [Time and time zones](#time-and-time-zones)
- [Deleting a user](#deleting-a-user)
- [Icons](#icons)
- [External sources](#external-sources)
- [The Discord bot](#the-discord-bot)
- [Local mode, login mode and remote access](#local-mode-login-mode-and-remote-access)
- [Backups, the lock and the CLI](#backups-the-lock-and-the-cli)
- [The two repos](#the-two-repos)
- [The contract package](#the-contract-package)

## Overview

```
RuneLite plugin (Java, fireside-plugin repo)
   │  HTTP to 127.0.0.1, or HTTPS through a Cloudflare Tunnel
   │  (from plugin 0.2.0, plain HTTP only to this computer)
   │  Authorization: Bearer <API key>
   ▼
Server (Node.js, TypeScript, Fastify) ── SQLite file (DATA_DIR/fireside.db)
   │  also serves the built dashboard, on the same port
   ▼
Dashboard (React) in a browser on a PC or phone
```

One server process, one port. The API (`/api/v1`) and the dashboard's static
files come from the same origin. The server binds to `127.0.0.1` and never
listens on other interfaces unless `HOST` says so
([ADR 0005](decisions/0005-security-defaults.md)).

## Packages

The repo is a pnpm monorepo:

| Folder     | What it is                                                                                                                                                                                                                                                       |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/`  | Fastify app (`server/src/app.ts`), SQLite through Drizzle ORM and `better-sqlite3`, the CLI (`server/src/cli/`) and the seed generator (`server/src/seed/`). Migrations live in `server/drizzle/` and run at startup ([ADR 0001](decisions/0001-sqlite.md)).     |
| `web/`     | The dashboard: React, Vite, Tailwind, TanStack Query and React Router. Built into `web/dist`, which the server serves. Design rules: [design.md](design.md).                                                                                                     |
| `shared/`  | Zod schemas for every event and API request and response (`shared/src/schemas/`), the contract version, game data lists (`shared/src/game/`), the branding constants (`shared/src/branding.ts`), fixtures (`shared/fixtures/`) and the contract package builder. |
| `scripts/` | Tooling that is not part of the app: the docs check, the Chromium CSP check, UI snapshots, Docker image checks, the systemd installer, the GitHub repository settings.                                                                                           |

The server and the dashboard both import the schemas from `shared/`, so the
API has one definition. The dashboard only validates responses with Zod in
development and tests; Zod is kept out of the production bundle.

### The dashboard bundle

The production build is split so the first screen loads only what it needs:

- **First load:** the shell (menus, header, footer), Home, the login, invite
  and About pages, and the error pages, plus a `vendor` file with React, React
  Router and TanStack Query. The vendor file changes far less often than our
  own code, so a returning browser usually keeps it across a release
  (`build.rolldownOptions` in `web/vite.config.ts`).
- **Every other page** is its own chunk, loaded when it is first opened
  (`React.lazy` in `web/src/routing/page-components.ts`). A page behind a data
  check (`PageGate`, e.g. Bank) starts loading its code at the same time as the
  data it waits for.
- **Libraries for one place** load on their own: the charts (recharts, also for
  Home's net worth sparkline), the QR code for two-factor setup and the date
  picker.

All chunks are hashed files in `/assets`, served from the same origin and
cached for a year; `index.html` is never cached. There is no service worker
([ADR 0013](decisions/0013-no-service-worker.md)). After a release, a tab that
was open before it asks for chunks that no longer exist: it then shows "A new
version is available" with a Reload button instead of the page, and never
reloads by itself ([design.md](design.md), "Loading").

## Users and ownership

An instance has one or more users ([ADR 0010](decisions/0010-multi-user-invite-only.md)).
Users are fully separate: no shared views, comparisons or rankings, and an
admin can't see other users' game data in the dashboard.

- **`users`** has a role (`admin` or `member`), an optional password hash
  (argon2id), `can_create_api_keys` and the two-factor columns. The first
  user (`admin`) exists from the start, without a password.
- **API keys belong to a user.** Every event that arrives with a key gets the
  key's owner as `events.user_id`. The plugin never sends a user.
- **An OSRS account is (user, account hash)**
  ([ADR 0004](decisions/0004-accounts-by-account-hash.md)). If two users send
  data for the same account hash, each gets their own copy. `account_ids` gives
  each pair a stable ID that the dashboard uses in URLs; `rebuild` never
  changes it.
- **Everything derived hangs off an account, a session or an event**, so it
  follows the owner. Shared between users: item, skill and boss icons, game
  data, GE prices and the external source status.
- **Ownership is checked in one place.** `server/src/routes/account-scope.ts`
  turns `:accountId` into the user's account IDs (`all` means "all my
  accounts"). Another user's ID gives exactly the same `404` as an unknown ID,
  also for an admin. The read modules in `server/src/read/` only take account
  IDs that were already checked. `server/src/db/owner-filter.test.ts` reads the
  source and fails if a query filters `events`, `accounts` or `account_ids` on
  account hash without the user. `server/src/routes/access-control.test.ts`
  tries every route with another user's IDs.
- **Event and session IDs from the plugin are global.** An event that points
  at another user's session is rejected.

## From the plugin to the database

1. The plugin builds events (session start, summary and end, AFK periods,
   XP snapshots, loot, kill counts, raid purples, bank, quests and diaries,
   pets; plugins before 0.2.0 also heartbeats). Each has a UUIDv7 `eventId`
   that is strictly increasing, also within one millisecond. The plugin writes
   events to a queue on disk and sends them in batches. From 0.2.0 it syncs
   only at login, at logout, on **Sync now**, at the end of a raid with a
   purple, and otherwise at most every hour
   ([ADR 0022](decisions/0022-batched-sending-without-heartbeats.md)), so
   events can arrive up to an hour after they happened. What it sends, field
   by field, and when: [data-collected.md](data-collected.md#how-often).
2. `POST /api/v1/ingest` checks the API key (`server/src/auth/ingest-auth.ts`),
   the body size (1 MB) and the batch size (500 events), and the per-key rate
   limit (120 requests a minute).
3. Each event is validated on its own against `eventSchema`
   (`server/src/ingest/validate.ts`). A bad event is rejected without failing
   the rest of the batch.
4. Valid events are stored unchanged in `events` and committed
   (`server/src/ingest/store.ts`). An `eventId` that is already stored is a
   duplicate and is not stored again, so the plugin can always retry safely.
5. The new events are projected into the derived tables (below), and the
   response lists `accepted`, `duplicates` and `rejected`. A projection error
   never rejects or loses a raw event.

Unknown game data (a new item, boss, skill, world type or location) is stored
and shown by name. It never causes an error.

## Raw events and projections

[ADR 0003](decisions/0003-raw-events-and-projections.md) is the rule: raw
events are stored unchanged before anything else, and every derived table can
be rebuilt from them.

- **`events`** keeps the event as sent (`payload` as JSON) with its owner,
  key, `received_at`, and two status columns: `processed_at` and
  `projection_error`. The status columns are not part of the raw data.
- **Projections** (`server/src/projections/`) each have `apply` (one event),
  `reset` (clear before a rebuild) and `snapshot` (compare two databases in
  tests). The registry is `server/src/projections/index.ts`. They fill
  accounts and name history, XP snapshots, loot, kill counts and PBs, raid
  purples, sessions and their summaries, bank and potion storage, quests and
  diaries, pets, and mark weekly summaries for recomputation.
- **Bank snapshots without inventory or equipment.** Since contract 1.44.0
  each of the two lists may be left out of a `bank.snapshot` ("not sent",
  which is unknown, not empty). `bank_snapshots` then has `NULL` in that
  list's totals (and in `inventory_cash`), and the stored items of each list
  belong to the newest snapshot that sent it, not to the newest bank
  (`server/src/projections/bank.ts`). Net worth (`bank/summary`,
  `bank/history`, the weekly summary) and `bank` carry the last list sent
  forward until a snapshot sends it again, and mark how old it is
  (`carriedItemsAt`, and `takenAt` on each list) and whether it is older than
  its own account's bank (`carriedItemsCarriedForward`, worked out per
  account). A list an account never
  sent is left out of the value and marked (`carriedItemsUnknown`), never
  counted as 0. The dashboard shows "Not sent" for it and "As of <date>" for
  lists older than the bank.
- **One kill count observation per kill.** A kill usually sends a `kc` event
  and a `loot` event with the same `killCount`. `kc_observations` keeps one row
  per (account, normalized boss, kill count): a `kc` event before a loot
  event, then one with a time or PB before one without, then the earliest
  (`occurred_at`, `event_id`). Loot with no matching `kc` (e.g. chests with
  another count message) still gives a row (`server/src/projections/kc.ts`).
- **Order doesn't matter.** Events can arrive in any order (the plugin sends
  old batches after downtime). A projection must give the same result for the
  same set of events, whatever order they came in. Events are always ordered
  by (`occurred_at`, `event_id`); `received_at` is never used. Projections use
  one of two styles: a keyed insert (one derived row per event), or a refresh
  of the affected key (an account, a session) from the raw events.
- **Failures stay contained.** Projection runs in its own transaction after
  the raw events are committed, with a savepoint per event. A failing event
  rolls back only its own derived changes and gets `projection_error`. Lookups
  into `events` only read events that were processed, so a failed event never
  affects anything. `pnpm cli reprocess` retries only failed events. Events
  that were never processed (a crash between the two steps) are processed at
  the next startup.
- **Tests:** `server/src/projections/testing.ts` compares a rebuild with
  projecting in the given order, in random orders, in random batches with
  duplicates, and with a random part of the events failing. Every projection
  test uses it.

Raw data from external sources follows the same rule in its own table,
`external_snapshots` (see [External sources](#external-sources)).

## Rebuild

`pnpm cli rebuild` and `POST /api/v1/admin/rebuild` (admin) both call
`rebuildDerivedTables` in `server/src/admin/rebuild.ts`:

1. Clear the status of every event, so failed events are tried again.
2. `reset` every projection (in reverse registry order).
3. Replay every event ordered by (`occurred_at`, `event_id`) in one
   transaction, with one clock reading for session timeouts.
4. Rebuild the collection log tables (and the pets that come from it) from
   `external_snapshots`.

Afterwards the current rules version of every projection is stored in
`projection_versions`.

Account IDs are kept. Tables that are not derived are never touched: users,
sessions and devices, API keys, invites, audit log, settings, icons, the
hourly and daily price sums, `external_snapshots`, `clog_reads` and the collection log
source. The one exception is the user's raid split choices: a rebuild (and a
retry that projected an event) removes those whose drop is definitely gone,
by the rules in [Raid split choices](#raid-split-choices). It never moves or
edits one. `pnpm --filter @fireside/server
check-migration` uses a rebuild to check that a migration keeps the derived
tables the same.

### Rule changes

A change to a projection's rules for existing events bumps its `version`
([ADR 0017](decisions/0017-projection-rule-changes-recompute-at-startup.md)).
At startup, after migrations and in the same transaction,
`server/src/projections/versions.ts` brings every projection with an older
stored version up to date. It uses the projection's `recompute` if it has one
(sessions: refresh every session, then empty the `weekly_summaries` cache;
kc: delete every observation that is not its kill's, recompute the KC gains of
the sessions that saw an affected boss, then empty the weekly cache; bank:
rebuild the bank tables from its events), and otherwise a full rebuild. Then
it stores the current versions. A recompute only replays events that
projected: events whose projection failed keep their error, and
`pnpm cli reprocess` replays them. The copy before
migrating is taken first, and the server listens only afterwards, so ingest
waits. `check-migration` allows the recomputed tables to differ and compares
them with a rebuild instead.

## Raid split choices

The split tracker's choices (mode, own value, party size, nickname, note, in
`raid_drop_choices`) are typed by the user and can't be rebuilt from raw
events. [ADR 0020](decisions/0020-raid-split-choice-keys.md) has the rules;
the code is in `server/src/raids/choice-keys.ts`.

- Own purples arrive twice, as a `raid.special_loot` event (`SELF`) and as an
  item in the chest's `loot` event, and count once
  (`server/src/projections/raid-special-loot.ts`). Each `SELF` event, oldest
  first, takes the unmatched chest purple of the same raid and item **nearest
  to it in time**, the older one on a tie.
- A drop with its own event is keyed by that event (index 0). A purple known
  only from the chest (no `SELF` event, or one that failed or hasn't been
  projected yet) is keyed by the chest's `loot` event and the item's position.
- Choices **never move on ingest, retry or rebuild**: the chest an event is
  matched with can still change while events arrive. A drop reads both keys,
  merged field by field (the row changed last wins, but an empty field never
  replaces a filled one).
- **An edit collapses them**: what the owner saw plus the change becomes the
  whole row under the event key, and the chest row is deleted, so a cleared
  field stays cleared.
- The upgrade to nearest-chest matching (`raid-special-loot` version 2) moves
  chest-key choices to their drop's event key before re-matching, so each
  stays on the drop the owner saw.
- A choice whose drop isn't shown is kept while its event failed or hasn't
  been projected. After a rebuild, a retry that projected an event, or that
  upgrade, a choice is deleted if its event was projected without an error
  and no drop has its key. The log gets the count, never the text.
- Deleting a user deletes their choices with their events
  ([Deleting a user](#deleting-a-user)). `check-migration` checks that every
  choice of a projected event is shown, and that the upgrade changed the
  choices only as it should.

## Sessions

A session is what the plugin calls one login: `session.start` to
`session.end`. There are two kinds, and the server handles both
(`server/src/projections/sessions.ts`):

- **Legacy sessions**, from plugins before 0.2.0: a `session.heartbeat` every
  60 seconds, and no `session.summary`.
- **Summary sessions**, from plugins on contract 1.44.0: no heartbeats
  ([ADR 0022](decisions/0022-batched-sending-without-heartbeats.md)). World
  and world types come once, in `session.start`. Just before `session.end`
  the plugin sends a `session.summary` with the session's start, end, active
  and AFK seconds. After a crash it sends a recovered summary
  (`recovered: true`) and `session.end` (`crashed`) when it starts again. The
  plugin syncs at login, at logout and at most every hour, so these events
  can arrive up to an hour late.

How the session row is built, per `sessionId`, from its events sorted by
(`occurredAt`, `eventId`), so the result is the same in any arrival order:

- **The summary**, if there are several (the plugin never sends that): one
  with `recovered: false` before a recovered one, then the latest. A resent
  summary has the same `eventId` and is a `duplicate` at ingest.
- **Start:** a recovered summary's `startedAt`, else the first
  `session.start`, else the summary's `startedAt`, else the earliest the
  session has seen (its first event, or an earlier AFK period start).
- **End:** a recovered summary's `endedAt`, else the first `session.end`,
  else the summary's `endedAt`, else open.
- **End reason:** `session.end`'s, else `crashed` for a recovered summary,
  else `ended` (a summary arrived without a `session.end`), else the timeouts
  below.
- **Active and AFK time:** from the summary when there is one, also if the
  session has heartbeats (`duration_seconds` is then their sum). Otherwise
  the duration minus AFK periods, as below.
- **World and world types:** from `session.start`, else from the first
  heartbeat, else none.

- The session row is recomputed from the session's processed events every time
  one of its `session.*` events is projected, so it is the same in any arrival
  order. XP, loot and KC events never create a session row.
- Without a `session.end` or summary, a session is closed by the server
  (`server/src/jobs/session-timeout.ts`, every minute), with
  `end_reason = timeout`:
  - With heartbeats: after 10 minutes without one, at the last heartbeat.
  - Without heartbeats: only after 24 hours without any `session.*` event, at
    the last one. This close is provisional: the plugin sends nothing for up
    to an hour while it runs, and a crashed client sends its recovered
    summary at the next start.
    A real `session.end` or summary that comes later replaces the timeout. This
    compares the plugin's `occurredAt` with the server's clock, so both
    machines need a synchronized clock; `GET /ingest/verify` returns
    `serverTime`, and the plugin warns about more than a minute of skew.
- AFK periods are counted once even when they overlap, and active time is the
  duration minus AFK.
- The plugin sends `session.afk` only when an AFK period ends. Until then, AFK
  is estimated from the heartbeat `idle` flag. Each run of consecutive idle
  heartbeats counts as AFK from its first to its last idle heartbeat, minus
  every part a stored `session.afk` period covers. What is left, if it has a
  length above zero, is stored in `session_afk_estimates`. A run of one
  heartbeat has no length. The plugin sets `idle` only during an AFK period, so
  idle time after a real period's end belongs to a new period, even within one
  run. A real `session.afk` therefore always wins, also when it arrives late or
  out of order. A session closed by `timeout` (a killed client) keeps its
  trailing idle run as AFK up to its end, by the same rule. The estimate is
  rewritten whenever the session row is refreshed, and it never depends on the
  clock.
- The estimate starts at the first idle heartbeat, and the plugin sets `idle`
  only once the AFK threshold has passed. So until the real `session.afk`
  arrives, the estimate is short by the threshold plus up to one heartbeat
  interval.
- A session with a summary gets no estimate: the summary's AFK time is the
  plugin's own.
- Every view (session detail, Sessions, screen time, the calendar and the
  weekly summary) reads real and estimated periods the same way
  (`server/src/read/afk-periods.ts`) and has no AFK rules of its own.
- **Play time per local day and hour** has one rule, `playtimeSlices` in
  `server/src/read/playtime.ts`. Screen time, its worlds and heatmap, the
  calendar on Home and the weekly summary all use it, so they always agree:
  - A legacy session counts 60 seconds per heartbeat, at the heartbeat's
    time. It is AFK if an AFK period has `started_at <= at < ended_at`.
  - Every other session counts its span `[started_at, ended_at]`. The parts
    no AFK period covers share its active seconds, and the AFK periods share
    its AFK seconds, in proportion to their length and rounded so they add up
    exactly to the session row. The span is cut at every local hour, so a
    session across midnight, or on a day with a DST change, is split
    correctly.
  - **An open session counts no play time until it is synced** (until its
    summary or `session.end` arrives, or the 24-hour timeout closes it). The
    dashboard may show how long an online session has lasted in its own row,
    but that time is never in the totals, the calendar or the weekly summary.
  - Only heartbeats have the world's location and activity, so the
    Locations card only counts legacy sessions.
- Stored weekly summaries are invalidated from the session's earliest
  `started_at`, first `session.*` event, first summary start, first
  heartbeat or first AFK period start, before or after the change. Closing a
  session without heartbeats by the timeout invalidates its weeks too, since
  it then gets play time (`server/src/projections/weekly-summaries.ts`).
- **Online** for sessions without heartbeats comes from two facts in
  `GET /accounts`: `latestSession.startReceived` (the newest session's
  `session.start` has arrived) and `lastIngestAt` (when the server last
  received any event for the account, by its own clock). An account is
  online while that session is open, its start has arrived, and
  `lastIngestAt` is less than 75 minutes ago (`ONLINE_LIMIT_MS` and
  `isOnline` in `shared/src/sessions.ts`). The dashboard applies it, with
  a grace for world hops ([design.md](design.md#online)), and polls only
  `GET /accounts`, refreshing a page when `lastIngestAt` moves.
- A world hop ends one session and starts another. The dashboard shows hops
  less than 2 minutes apart as one row.
- Gains in a session (XP, kill counts, loot) are never negative.

## Time and time zones

All timestamps are UTC ISO 8601 with milliseconds, in events, the database and
the API. Days, ISO weeks, the heatmap and the calendar are computed on the
server in `TZ` from `.env`, and the dashboard shows every time in that same
zone (it reads it from `GET /api/v1/health`), never in the browser's. `TZ` is
one value for the whole instance.

## Deleting a user

The one exception to "raw events are never changed": deleting a user (by an
admin, or by the user under Settings → Profile) removes every row that
belongs to them, raw events and `external_snapshots` included.
`deleteUser` in `server/src/users/delete-user.ts` does it in one transaction,
table by table. Rows are removed whole, never edited.

No other user's rows point at the deleted user's rows (event, session and
account IDs are per user), so a rebuild of what is left gives every other user
the same derived tables as before, and the same as a database where the user
never existed. `server/src/users/delete-user.test.ts` checks that, and checks
every table in the database, so a new table with user data fails the test
until it is added to the deletion. Copies stay in the backups until they age
out.

## Icons

Item, skill and boss icons come from the user's own RuneLite client
([ADR 0015](decisions/0015-icons-from-the-users-client.md)). The plugin asks
`POST /ingest/icons/wanted` which ones the server is missing and uploads those
with `POST /ingest/icons`. They are stored in `item_icons` and `named_icons`,
shared by the instance. Icons are resources, not events: they never go into
`events`, have no projection, and `rebuild` never touches them.

The server checks the PNG structure and size (`shared/src/png.ts`) and never
decodes or re-encodes an image. The first icon for a key is kept; a later
upload for the same key is answered `unchanged`. The icon endpoints answer
with `Content-Security-Policy: default-src 'none'` and `nosniff`. The repo,
fixtures, seed data and Docker image never contain game graphics; the
dashboard shows placeholders until an icon is uploaded.

## External sources

The server makes no network calls unless the owner turns a source on
([ADR 0014](decisions/0014-external-calls-through-one-module.md)):

- **One module.** Every call goes through `server/src/external/client.ts`, the
  only place in `server/` that may use `fetch`. ESLint bans `fetch`,
  `XMLHttpRequest`, `WebSocket`, `EventSource` and the network modules
  everywhere else. Two exceptions, with the reason in the code: `pnpm seed
--url` (the user's own server) and the Docker health check (loopback).
- **Off by default.** A call is only made when the source's flag in `.env` is
  on **and** `USER_AGENT_CONTACT` is set. With the flag on and no contact, the
  server starts, logs one warning and calls nothing.
- Each source (`server/src/external/sources.ts`) has one allowed `https`
  origin without redirects, a timeout, a size limit, retries and a minimum
  interval. Every request sends the User-Agent from `server/src/user-agent.ts`.
  Logs never have headers, query strings or bodies.
- **Tests never reach the network.** `server/vitest.setup.ts` replaces the
  global `fetch` with one that throws; tests that need a response pass a mock.

The sources today:

- **OSRS Wiki Prices** (`PRICES_ENABLED`): Grand Exchange trades per hour,
  used only for what exists now (the latest bank, potion storage, net worth).
  Everything that already happened keeps the price from when it happened;
  prices never change raw or derived data
  ([ADR 0021](decisions/0021-prices-from-hourly-volume-weighted-averages.md)).
  - **Source:** `/api/v2/osrs/1h?timestamp=<hour start>` without `id`: every
    item's average price and volume on each side (insta-buy, insta-sell) in
    one hour. Each hour is asked for once, 10 minutes after it ends
    (`server/src/prices/fetch.ts`). `price_hours` keeps the 48 hours up to
    the newest stored one, `price_days` the same sums per UTC day for 35 days
    (`price_day_hours` counts each day's hours). Counted back from the newest
    stored hour, never from the clock.
  - **Price rule** (`server/src/prices/rule.ts`): the volume-weighted average
    of all trades in a window, both sides. A side without trades is not used.
    When one side's average is more than 2× the other's, only the side with
    more trades counts, so one odd trade or a stale side does not move it.
  - **Current price** (`server/src/prices/history.ts`): the 24 hours up to the
    newest stored hour; without trades then, the last 7 UTC days, then the
    item's newest day with trades, then the snapshot price. Bank, summary,
    potion storage and Price movers use the same price, so the movers' sum
    explains the change in net worth. Values can differ slightly from
    RuneLite's own GE value, which is the midpoint of the latest insta-buy
    and insta-sell (`/latest`).
  - **Price movers:** 24 h compares with the 24 hours before the current
    window; 7 d and 30 d with the UTC day whose middle is nearest to the
    window's middle that long before (the label ± 12 hours). A period shows
    only when both windows have all their hours, and an item only when it
    traded in both. `baselineAt` is the end of the window compared with.
  - **When** (`server/src/jobs/prices.ts`): a catch-up fetches every missing
    settled hour of the last 48, oldest first, at most 48, one request at a
    time with the source's 10 s spacing. It starts when an hour is missing
    and bank data is read (bank, summary, price movers, potion storage) or a
    session of any account is open, and when the newest stored hour is 24
    hours behind, so every UTC day gets all its hours, or the last request
    failed an hour ago. An hour whose response is unusable (another hour,
    too few items, another shape) is counted in `price_hour_failures` and the
    catch-up goes on with the next hours; after 3 failed catch-ups that hour
    is skipped and stays missing. A network or HTTP error ends the catch-up
    and counts against no hour. A read never waits: it
    answers with the stored prices (`prices.fetchedAt` says when they were
    last fetched), and the catch-up runs in the background. When those prices
    are over an hour old, the dashboard asks the account's bank, summary,
    price movers and potion storage again once, a few seconds later, so they
    all show the new prices.

  Never more than one catch-up at a time, and nothing within an hour of a
  failed request. Stored hours are never fetched again, so a restart makes no
  extra call. That is about 24 calls a day (about 278 KB each), with use or
  without: one per hour while in use, one batch of about 24 a day when idle.
  The first start, or a start after the server was off, makes up to 48 in one
  catch-up (about 8 minutes).

- **RuneProfile** (`RUNEPROFILE_ENABLED`): the collection log, per account,
  only for accounts the owner turned it on for. Responses are stored exactly as
  received in `external_snapshots`, only when the tabs, pages or items changed.
  Fields Fireside does not know are ignored, so a new kill count alone is not a
  change; a known field that is missing or has another type fails the sync and
  keeps the last good collection log. The
  `clog_*` tables are derived from them and rebuilt by `rebuild`. `clog_reads`
  records when each read succeeded, so new items can be placed in the session
  before the read.

`events` is only for the plugin: an external response has no event ID,
session or key, and made-up values would make the raw data dishonest. That's
why external data has its own raw table.

What each source receives: [data-collected.md](data-collected.md#external-services).

## The Discord bot

An optional bot in one Discord server, with slash commands under `/fireside`
([ADR 0023](decisions/0023-discord-bot-through-one-gateway-module.md), set up as
in [discord.md](discord.md)). It is the one exception to the external sources'
module, because it keeps a connection open instead of making requests.

- **One module.** `server/src/discord/client.ts` is the only file that imports
  `@discordjs/core`, `@discordjs/ws` or `@discordjs/rest`; ESLint bans them and
  `ws` everywhere else in `server/`. The rest of the bot only sees the small
  `DiscordClient` interface, so tests use a fake and never reach Discord.
- **Out only.** It connects to Discord's gateway (a WebSocket out) with only
  the `Guilds` intent, and makes REST calls. Nothing listens; the server still
  binds to `127.0.0.1`.
- **Off by default.** It starts once the server listens, and only with
  `DISCORD_ENABLED`, `DISCORD_GUILD_ID` and a token file that only its owner
  can read (`server/src/discord/token.ts`). The token never goes into the
  config or a log.
- **Never in the way.** A missing token file, a refused token or Discord being
  down is logged and leaves the rest of the server as it is. A failed start is
  retried with growing waits (30 s up to 10 minutes); a refused token is not.
  The bot is stopped before the database closes.
- **One server.** At every start the bot replaces its commands in
  `DISCORD_GUILD_ID`. Commands from anywhere else are refused, and it leaves
  every other server it is in or is added to (`server/src/discord/bot.ts`).
- **Answers** are only visible to the person who asked, and never ping anyone.
  Each subcommand has a definition and a handler in
  `server/src/discord/commands.ts`.
- **Links** tie a Discord user to a Fireside user (`discord_links`, one each
  way). The user makes a one-time code in the dashboard (`discord_link_codes`:
  a SHA-256 hash, 10 minutes, one per user) and gives it to `/fireside link`,
  as an option or in a form. Using a code, checking the user and adding the
  link happen in one transaction (`server/src/discord/links.ts`). Wrong codes
  are limited per Discord user: 5, then a growing wait up to 15 minutes. Both
  tables are only state, not derived from events, and deleting the user
  removes them. Audit actions: `discord.link`, `discord.unlink`. A link also
  keeps the Discord username and server name, which Discord sends with every
  interaction; they are stored at linking and refreshed with every command or
  form from that Discord user (`refreshDiscordNames`), and shown to admins in
  Settings → Users.
- **Joining** with `/fireside join` makes an ordinary invite
  (`via = 'discord'`, no creator, the Discord user ID and names on the invite)
  in one transaction that checks the admin's settings, the member's roles
  (sent by Discord with each command), an existing link, `MAX_USERS` and the
  open invite limit, and revokes the asker's previous one
  (`server/src/discord/join.ts`). Accepting it creates the user and the link
  in the same transaction, and clears the ID. The settings live in
  `server_settings` (`server/src/discord/settings.ts`). Links are limited to 3
  an hour per Discord user, in memory. Audit actions: `invite.create` and
  `invite.revoke` with no actor.
- **Own account:** `/fireside reset-password` and `/fireside api-key` act only
  on the user the asker is linked to (`server/src/discord/account.ts`). A
  reset link is the dashboard's kind (`via = 'discord'`, made by the user
  themself, valid 1 hour); admins only get one with two-factor authentication
  on. An API key is made with `createApiKey`, the dashboard's own rules
  included, and only while the admin's `apiKeyCommand` setting is on; it is
  checked again when the name form arrives. 3 of each an hour per Discord
  user, in memory. Audit actions as in the dashboard, with the user as actor.
  The answer with the link or key has an "I've copied it" button that deletes
  it; otherwise a timer in `bot.ts` deletes it after 5 minutes (timers live
  in memory and are lost on restart; Discord drops a private answer on reload
  anyway).
- **Posts** ([ADR 0025](decisions/0025-discord-posts-only-with-consent.md)):
  the admin's routes (`discord_routes`: channel, type, minimum value) and
  each user's choice per account (`discord_account_posts`, off without a
  row). `storeEvents` takes an `onStored` hook that the ingest route sets
  only with `DISCORD_ENABLED`: for each newly stored event it adds a row to
  `discord_outbox` per enabled route of a type that takes it (a `loot`
  event with an item worth the minimum or a raid purple, a new `pet.drop`, a
  `kc` milestone or personal best, a level milestone, quest or diary), in
  the same transaction (`server/src/discord/posts/queue.ts`). Levels,
  quests and diaries compare the snapshot with the account's previous one,
  read from `events`, since the projections only run after this
  transaction; a snapshot with a newer one already stored never posts. The
  projections never come here, so `rebuild`, `reprocess`, startup and
  recomputes post nothing, and the unique (event, route) key keeps a drop
  from being posted twice. With `skipOldDrops` (default on) events over 6
  hours old on arrival are skipped. While connected, the bot runs the sender
  every 5 seconds (`server/src/discord/posts/sender.ts`): oldest first, it
  checks consent, that the user isn't deactivated and the route again
  (cancelled otherwise), expires posts
  over 6 hours old with `skipOldDrops` (weekly summaries at Wednesday noon), waits up to 2 minutes for a missing item icon from
  `item_icons` (skill and boss icons from `named_icons` never wait), builds the embed (`posts/message.ts`) with the account's
  current name, and posts it through `client.ts` with the icon attached,
  scaled up 2–3× with nearest neighbour (`posts/icon-scale.ts`, with
  `pngjs`) because Discord shows small thumbnails at their own size.
  Milestones (levels, kill counts, personal bests, quests and diaries) keep
  one row per event and route, but the sender combines the waiting ones of
  the same account and channel into one post when it sends them
  (`posts/milestones.ts`): 30 seconds after the newest arrived, or 2 minutes
  after the oldest, with only the best time, kill count and level. The rows
  are checked one by one before that, and are sent or retried together.
  400, 401, 403 and 404 fail at once; network errors and every other answer
  are retried after 30 s, 2, 10 and 30 minutes. Finished rows are deleted
  after 30 days, and rows never sent 30 days after they were made, by the
  sender and by an hourly cleanup job that runs with the bot off too
  (`server/src/discord/cleanup.ts`, which also deletes expired link codes
  and clears Discord users from invites that are no longer open). Once a minute
  the bot also checks for the shared weekly summary
  (`server/src/discord/posts/weekly.ts`): from Monday 12:00 to Wednesday
  12:00 in `TZ` it sums last week's `weekly_summaries` of the accounts with
  posts on and adds one outbox row per `weekly_shared` route, with `week`
  set and no user, account or event (a partial unique index on week and
  route keeps it to one), or a `skipped` row with fewer players than
  `weeklyMinPlayers`. The sender sends it without a consent check and
  expires it after Wednesday noon. For each `weekly_account` route it also
  adds a row per account whose `discord_account_posts` has both `enabled`
  and `weekly`, with the account's own week (a `skipped` row for a week
  with nothing in it; a partial unique index on week, route and account);
  the sender checks both again before it goes. Before a post goes, `posts/emojis.ts`
  finds or makes the emojis for its skill, boss and coin icons on the bot's
  application (`discord_emojis`: one per application and icon hash, at most
  3 new per post, a failed icon tried again after an hour) and the sender
  puts them in the text; the once-a-minute check also deletes emojis of icons
  that changed, or all of them with `emojis` off, 5 per run
  ([ADR 0026](decisions/0026-icons-as-discord-emojis.md)). All four tables are state, not derived;
  deleting a user removes their rows (the shared summaries have none). Audit actions:
  `discord.route.create`, `discord.route.update`, `discord.route.delete`
  (the admin), `discord.posts.update` (the user, target `account:<id>`).
- **Logs** start with "Discord" and hold only a status or error code, never
  the token, an interaction token, command options, link codes, invite or
  reset links, API keys or their names, Discord user IDs or names, channels
  or post content.

## Local mode, login mode and remote access

The mode is read from the database on every request
([ADR 0011](decisions/0011-local-and-login-mode.md)):

- **Local mode** (default): one user, no password, no login. The dashboard's
  API only answers requests from this machine: a loopback socket, a localhost
  `Host`, no proxy headers, and no cross-site `Origin` on changes
  (`server/src/auth/local-only.ts`). Anything else gets `403`.
- **Login mode**: as soon as any user has a password. Login is always needed,
  also on localhost. Sessions are database rows, so they can be revoked.
  Optional two-factor authentication, rate limits per IP and per username,
  and CSRF checks on every change.

Some things are outside the network check in both modes: the static dashboard
files (they hold no data), `GET /api/v1/health` (no data), and the plugin's
ingest routes, which need a valid API key instead
(`server/src/routes/web.ts`, `server/src/app.ts`).

Remote access goes only through a Cloudflare Tunnel
([ADR 0012](decisions/0012-remote-access-through-cloudflare-tunnel.md)):
`cloudflared` on the same machine connects out to Cloudflare and forwards to
`127.0.0.1`. With `TRUSTED_PROXY=cloudflare` and an https `PUBLIC_URL`, login
mode accepts Cloudflare's headers on requests from loopback for the
`PUBLIC_URL` host, and reads the client IP from `CF-Connecting-IP`; the
`PUBLIC_URL` host only answers through that path. Setup:
[tunnel.md](tunnel.md).

Every response gets the security headers in `server/src/security-headers.ts`
(a strict CSP without inline scripts, `nosniff`, `no-referrer`, no framing),
and everything under `/api` is `Cache-Control: no-store`, except a found icon
(`private, max-age=86400, stale-while-revalidate=604800`: fresh for a day,
after that shown at once and checked in the background for up to 7 more days;
[ADR 0018](decisions/0018-icons-cached-privately-for-a-day.md)). The dashboard
has no service worker ([ADR 0013](decisions/0013-no-service-worker.md)), so no
user data is cached on a shared phone after logging out: only icons, which are
the same for every user.

## Backups, the lock and the CLI

- **One server per data folder.** The server holds an OS lock on
  `DATA_DIR/fireside.lock` (`server/src/backup/lock.ts`). A second server on
  the same folder exits with code 75. `pnpm cli` takes the lock when it is
  free; when a server holds it, the CLI opens the database without migrating
  and refuses if migrations are pending.
- **Startup order** (`server/src/open-data-dir.ts`): lock, private file
  modes (`0700` folders, `0600` files), a copy before migrations if any are
  pending (`fireside-pre-migrate-<time>.db`; no copy, no migration), migrate,
  private modes again.
- **Backups** (`server/src/backup/`): `VACUUM INTO` from a read-only
  connection into a temp file, checked with `PRAGMA integrity_check`, then
  gzipped as a stream (`node:zlib`) into a second temp file, read back
  through gunzip (CRC-32 and length), and only then moved to
  `fireside-<time>.db.gz`, never over an existing file. Temp files of an
  interrupted backup never count and retention removes them. At shutdown the
  server waits up to 10 seconds for a running backup, then stops it, before
  it releases the instance lock. Restore
  reads both `.db.gz` and older uncompressed `.db` backups, and unpacks into
  `DATA_DIR`. Temp files of an interrupted restore are removed at the next
  start that takes the instance lock. The copies taken before a migration or restore stay
  uncompressed. Daily at `BACKUP_TIME` in `TZ`, and at startup when the newest is
  older than 24 hours. Retention keeps daily, weekly and monthly backups, and
  every backup and pre-migrate or pre-restore copy ages out after the longest
  level that is on. `fireside.key` (the two-factor key) is never in a backup.
- **Restore** (`pnpm cli restore <file>`) needs the server stopped, checks the
  file, migrates a copy, and keeps the current database as
  `fireside-pre-restore-<time>.db`.

How to use them: [self-hosting.md](self-hosting.md#backups-and-restore).

## The two repos

| Repo                                                             | What                                                   | License      |
| ---------------------------------------------------------------- | ------------------------------------------------------ | ------------ |
| [`fireside`](https://github.com/enemyrpg/fireside)               | Server, dashboard, shared schemas and docs (this repo) | MIT          |
| [`fireside-plugin`](https://github.com/enemyrpg/fireside-plugin) | The RuneLite plugin                                    | BSD-2-Clause |

The plugin has its own repo because the RuneLite Plugin Hub builds a plugin
from the root of a repo ([ADR 0002](decisions/0002-two-repos.md)). The two
share the contract through the contract package.

## The contract package

The contract is everything the plugin and the server must agree on: the events
and the plugin's endpoints, and with them the rest of the API
([ADR 0007](decisions/0007-contract-package.md)).

- **Source of truth:** the Zod schemas in `shared/src/schemas/`. Objects are
  strict: an unknown field is rejected, so a new field needs a new contract
  version, and the server is updated before the plugin.
- **Version:** `CONTRACT_VERSION` in `shared/src/contract.ts` (semver). An
  addition (a new event type, field or endpoint) is a minor version; a field
  that keeps its shape but changes its documented meaning is a patch version;
  a breaking change needs a major version and a new `/api/v2` or event
  `schemaVersion`. The server reports the version in `GET /health` and
  `GET /ingest/verify`.
- **Fixtures:** `shared/fixtures/` has valid and invalid examples for every
  event and API schema. `invalid-semantic` fixtures are valid JSON Schema but
  rejected by the server (rules JSON Schema can't express). The shared tests
  run every fixture against the Zod schemas and the generated JSON Schemas.
- **Build:** `pnpm --filter @fireside/shared build` writes
  `shared/dist/contract/` (JSON Schemas under `schema/`, the fixtures,
  `manifest.json` and the license) and `shared/dist/contract-v<version>.zip`
  (`shared/src/contract-package/`).
- **Release:** pushing a tag `contract-v<version>` that points at a commit on
  `main` runs `.github/workflows/release-contract.yml`. It runs the shared
  tests, builds the package, checks that the tag matches `CONTRACT_VERSION`,
  and publishes the zip with a SHA-256 checksum as a GitHub release. A
  published version is never replaced; change the version instead. The tag
  is made by Fireside's own release (`release-please.yml`, after release-please
  creates `v<version>`) when that contract version isn't published yet, so
  there is one contract version per release; CI fails a contract change while
  `CONTRACT_VERSION` is already published
  ([ADR 0024](decisions/0024-one-contract-release-per-fireside-release.md)).
- **Pinned in the plugin:** `scripts/update-contract.sh <version>` in
  `fireside-plugin` downloads a release, checks the checksum and the manifest
  version, and copies it to `src/test/resources/contract/`. The plugin's tests
  validate what it sends against that pinned copy, and the plugin warns when
  the server's contract version is older than it needs.

A change to events or the API updates the schemas, the fixtures, the contract
version and the docs in the same pull request ([the contract rule](../CONTRIBUTING.md#the-contract-rule)).
