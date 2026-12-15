# What data Fireside collects

Fireside only handles your own game data. The RuneLite plugin sends it to the
Fireside server **you** set in its settings, run by you or someone you trust,
and nowhere else. There is no central Fireside service and no telemetry.

This page lists exactly what the plugin sends, what it never sends, what it
keeps on your computer, what the server stores and for how long, what the
server sends to other services when they are turned on, and how to delete it.
It is checked against the API contract (the Zod schemas in
[`shared/src/schemas/`](../shared/src/schemas/)) and the plugin's code.

**Contents**

1. [When the plugin sends anything](#when-the-plugin-sends-anything)
2. [How often](#how-often)
3. [What every request carries](#what-every-request-carries)
4. [Events, by setting](#events-by-setting)
5. [Icons](#icons)
6. [What is never sent](#what-is-never-sent)
7. [On your own computer](#on-your-own-computer)
8. [What the server stores, and for how long](#what-the-server-stores-and-for-how-long)
9. [External services](#external-services)
10. [Deleting data](#deleting-data)

## When the plugin sends anything

Only when all three are true:

- **Send data** is on in the plugin's settings (off by default),
- a **Server URL** is set, and
- an **API key** is set.

The plugin only talks to that server URL: it accepts plain `http(s)`
addresses only, never follows redirects (so the key can't be sent to another
host), and makes no request to any other host. "Open dashboard" opens the
same URL in your browser.

**https for a server on another machine.** From plugin 0.2.0, plain `http`
only works for a server on the same computer (`localhost`, `127.0.0.1` or
`::1`). For any other address the plugin sends nothing and asks for `https`.
Older plugins only warn.

Each kind of data below can be turned off under **Data** in the plugin's
settings, except sessions and AFK periods, which are always sent while
sending is on. Bank, quests and diaries, and pets are only read on normal
worlds (not Leagues, Deadman or beta worlds).

## How often

From plugin 0.2.0, the plugin collects events in its queue and sends them
together, in a **sync**:

- at login (once the connection is checked),
- at logout,
- when you press **Sync now** in the plugin's panel,
- a few seconds after a raid where a purple dropped (the whole queue, so
  several purples of one raid go together), and
- otherwise at most once every **60 minutes**, counted from the last
  successful sync.

Nothing else sends: not the size of the queue, and not a change of settings.
A long backlog is sent in several batches in one sync, and a failed sync is
retried later with a growing wait. There is no heartbeat and no live
position: what the dashboard shows is as of the last sync. Why:
[ADR 0022](decisions/0022-batched-sending-without-heartbeats.md).

| Data                                              | Created                                                                              | Sent                                                                                                      |
| ------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Session start (with world and world types)        | Login and world hop                                                                  | At login, else with the next sync                                                                         |
| Session summary and end, AFK periods              | Logout, hop, client closed, plugin stopped; AFK end                                  | With the next sync (logout always syncs)                                                                  |
| XP and levels                                     | Login, logout, and every 5 minutes if XP changed                                     | With the next sync                                                                                        |
| Loot, kill counts, PBs, pets, quests and diaries  | When they happen in the game                                                         | With the next sync                                                                                        |
| Raid purples                                      | End of the raid                                                                      | A few seconds later, with the whole queue                                                                 |
| Bank, potion storage, inventory and equipment     | Read at bank close; only the latest is kept                                          | At logout; on a world hop at most once an hour per account, with the next sync. Only if something changed |
| Item icons (only with **Upload item icons**, off) | New items; once per login, the collection log, skill and boss icons the server lacks | Right after a sync                                                                                        |

Plugins before 0.2.0 send every 30 seconds or at 50 events, send a heartbeat
every minute, and send the bank when you close it (at most every 15 minutes).

## What every request carries

- `Authorization: Bearer <your API key>`.
- Your **IP address**, as with any web request. The server never stores it
  in the database; it only appears in the server log for security events (see
  [below](#what-the-server-stores-and-for-how-long)).
- RuneLite's HTTP client's own User-Agent. The plugin sets none of its own.

Every event has the same envelope:

| Field           | What it is                                                                   |
| --------------- | ---------------------------------------------------------------------------- |
| `eventId`       | A random ID (UUIDv7), so the same event is never stored twice                |
| `schemaVersion` | The event format version                                                     |
| `type`          | The event type below                                                         |
| `accountHash`   | RuneLite's account hash, which tells your OSRS accounts apart. Not your name |
| `occurredAt`    | When it happened in the game (UTC)                                           |
| `sessionId`     | A random ID for the play session                                             |
| `payload`       | The data for that type                                                       |

The server rejects any field it doesn't know, so the plugin can't send more
than what is listed here.

## Events, by setting

### Always (sessions)

| Event               | Payload                                                                                                                                                                                                                                                                                                         |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.start`     | Your own display name, account type (normal, ironman, group ironman …), world, plugin version                                                                                                                                                                                                                   |
| `session.start` ¹   | Also the world types (members, PvP …), sent once per session. The world may be left out                                                                                                                                                                                                                         |
| `session.heartbeat` | Only plugins before 0.2.0, every minute: region ID, world, world types, the world's location and activity from the world list, and whether you are idle (used to count ongoing AFK time before `session.afk` arrives). Deprecated since contract 1.44.0: still sent by plugins before 0.2.0, and still accepted |
| `session.afk`       | Start and end of a period you were AFK (no input for the AFK threshold, 5 minutes by default)                                                                                                                                                                                                                   |
| `session.summary` ¹ | Sent just before `session.end`: when the session started and ended, active and AFK seconds, and whether it was recovered after a crash. No world or location                                                                                                                                                    |
| `session.end`       | Why it ended: logout, client closed or world hop                                                                                                                                                                                                                                                                |
| `session.end` ¹     | Also: plugin stopped, or crashed (sent after a restart, for a session that never ended)                                                                                                                                                                                                                         |

Rows marked ¹ are accepted by the server from contract 1.44.0 and sent by
the plugin from 0.2.0. Plugins before 0.2.0 don't send them.

### XP

| Event         | Payload                                                                             |
| ------------- | ----------------------------------------------------------------------------------- |
| `xp.snapshot` | XP and level for every skill, at login, at logout and every 5 minutes if it changed |

### Loot

| Event  | Payload                                                                                                                                                                                        |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `loot` | The source (an NPC with its name, ID and combat level; an event, clue or other source by name; or **a player, always without a name**), the items (ID, name, quantity, GE and high alch price) |

### Kill counts

| Event        | Payload                                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `kc`         | Boss or activity, kill count, and when the game shows them: kill time, personal best and team size                                          |
| `pb.records` | Your own raid personal bests per team size, when you open The Fractured Archive's records table yourself. The plugin never opens it for you |

This setting also covers the kill count attached to `loot` and
`raid.special_loot`.

### Raid purples

| Event               | Payload                                                                                                                |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `raid.special_loot` | The raid, the item (ID, name, quantity, GE price), **who got it: `SELF` or `TEAMMATE` only**, team size and kill count |

### Bank

| Event                     | Payload                                                                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bank.snapshot`           | Your bank as the game has it (tab sizes, items in order with placeholders, quantity, GE and high alch price), inventory and equipment                                 |
| `bank.snapshot` ¹         | Inventory and equipment may be left out. Left out means "not sent", which is not the same as empty. The server then keeps showing the last ones sent, with their date |
| `potion_storage.snapshot` | The potions in potion storage, with doses and prices                                                                                                                  |

Rows marked ¹ are accepted by the server from contract 1.44.0 and sent by
the plugin from 0.2.0. Plugins before 0.2.0 don't send them.

From plugin 0.2.0: read when you close the bank (the event has the time of
that read), but only the latest read is kept, in memory. It is queued at
logout (also when the client closes or the plugin stops), and on a world hop
at most once an hour per account (the time is remembered across restarts),
and only if something changed since the last one queued for that account.
Older plugins send it when you close the bank, only if something changed,
and at most once every 15 minutes per account. The plugin only reads the
game's own item containers and bank tab settings, never the layout of other
plugins.

### Quests and diaries

| Event              | Payload                                                                           |
| ------------------ | --------------------------------------------------------------------------------- |
| `quests.snapshot`  | Quest points, and every quest and miniquest: not started, in progress or finished |
| `diaries.snapshot` | Which achievement diary tiers are completed, per region                           |

### Pets

| Event      | Payload                                                                                                                                                                                 |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pet.drop` | Which of the game's pet messages you got (followed you, went to your backpack, duplicate), and the plugin's guess of which pet and from what (based on your latest kill, loot or skill) |

The text of the message is never sent.

## Icons

With **Upload item icons** on, the plugin uploads small PNG
images (at most 64×64) taken from your own RuneLite client, so the dashboard
can show them: item icons the server doesn't have yet, skill and boss icons,
and once, about 1,800 collection log icons. They are stored only on your
server. Fireside's source code, Docker image and seed data contain no game
images. See [legal.md](legal.md).

From plugin 0.2.0 the setting is **off** by default (also for those who had
it on), and icons are only uploaded right after a sync. Older plugins have it
on by default. Without icons the dashboard shows the item's initials, and a
hint once.

The plugin also calls `GET /api/v1/ingest/verify` to check the connection.
It sends nothing but the key, and gets back the key's name and the server's
version and time.

## What is never sent

- **Other players' names.** Loot from another player is sent as `PLAYER`
  without a name. A raid purple is only `SELF` or `TEAMMATE`: the name in the
  game's message is only compared with yours and then dropped. The server
  rejects these events if they carry any other field.
- **Your location in the game** (map region or coordinates). Plugins before
  0.2.0 send the region in the heartbeat; from 0.2.0 it is never sent. The
  world is only sent at login and on a hop, in `session.start`.
- **Chat messages.** The plugin reads a few game messages (kill counts,
  drops, pets) and only sends the values in them, never the text.
- **Your Jagex password or login.** Fireside never asks for them. A Fireside
  login is a separate account on your server.
- Anything to any host other than your server.

## On your own computer

- **The queue:** `.runelite/plugin-data/fireside/queue/` in RuneLite's
  folder. From plugin 0.2.0 every running client has its own queue,
  `clients/<id>/pending.jsonl`, kept alive by a file lock (older plugins use
  one shared `pending.jsonl`). It holds events waiting to be sent, exactly as
  they will be sent (including your display name from `session.start`). They
  are removed once the server has them. A queue left by a client that closed
  or crashed is taken over and sent once by the next client.
  `rejected.jsonl`, shared by all clients, keeps events the server refused,
  for troubleshooting, and is never cleaned up automatically. While **Send
  data** is on, events are queued even if the server URL or key is missing;
  they are sent once both are set.
- **Crash checkpoints** (from plugin 0.2.0):
  `.runelite/plugin-data/fireside/session-checkpoints/`, one small file per
  open session with its ID, the account hash, its start, when it was last
  seen and its active and AFK time, written every minute and deleted when the session ends. Never sent as is:
  after a crash it becomes the `session.summary` and `session.end` of that
  session.
- **Bank state:** per account, a hash of the last bank and potion storage
  queued and when, in RuneLite's profile settings, so an unchanged bank is
  not sent again and the hourly limit on world hops holds across restarts.
- **The API key** is stored by RuneLite with the plugin's settings, as a
  secret setting.

## What the server stores, and for how long

A server you run stores this. On a server someone else runs, its admin
describes it on `/about` (linked from the login page and the footer).

| Where                                                   | What                                                                                                                                                                                                                                          | How long                                                                                                                               |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Users                                                   | Username, password hash (argon2id), 2FA secret encrypted with `fireside.key`, hashed recovery codes, when the user was created, last logged in or was disabled, chosen number format                                                          | Until the user is deleted                                                                                                              |
| Sessions                                                | A hash of the session token, times, the browser's user agent (200 characters). No IP                                                                                                                                                          | 30 days after last use, at most 90 days. Also deleted on logout, password change and deletion                                          |
| Remembered browsers                                     | A hash of the device token and times. No IP or user agent                                                                                                                                                                                     | Up to 365 days, at most 20 per user                                                                                                    |
| API keys                                                | The name you gave it, a hash, a short prefix, when it was last used                                                                                                                                                                           | Revoked keys are kept until the user is deleted                                                                                        |
| Invites                                                 | The admin's label, who created it and who used it, and whether it was made through Discord                                                                                                                                                    | Kept. When a user is deleted, the invite they came from loses its label and its link to them                                           |
| Audit log                                               | Time, the acting user's ID, the action (logins, password and 2FA changes, invites, reset links, key changes, Discord links and post choices, admin actions) and its target ID. No IP, names or secrets                                        | Kept. When a user is deleted, their own entries about themselves, their keys and their accounts go; other entries keep only the old ID |
| Game data (raw events and everything derived from them) | Per OSRS account: account hash, account type, display names and their history, sessions and play time (world, AFK, and region from plugins before 0.2.0), XP, loot, kill counts, PBs, bank and storage, quests, diaries, collection log, pets | Until the user is deleted                                                                                                              |
| Raid split tracker                                      | Nicknames and notes you type yourself for raid drops. Never sent by the plugin                                                                                                                                                                | Until you delete them, their drop is gone after a rebuild, or the user is deleted                                                      |
| RuneProfile data                                        | The raw RuneProfile response, only for accounts you turned it on for                                                                                                                                                                          | Until the user is deleted                                                                                                              |
| Memory (login limits)                                   | IP addresses (IPv6 per /64), usernames typed in failed logins, user IDs                                                                                                                                                                       | An hour after the last failure, or until restart                                                                                       |
| Memory (Discord limits)                                 | Discord user IDs of people who used `/fireside link`, `join`, `reset-password` or `api-key`, for their limits                                                                                                                                 | Up to an hour, or until restart                                                                                                        |
| Memory (2FA step)                                       | User ID and password hash between the password and the code                                                                                                                                                                                   | 5 minutes, or until restart                                                                                                            |
| Server log                                              | IP addresses only for security events: failed logins (never the username), wrong codes, invalid links, too many attempts, an IP blocked for requests without a valid key                                                                      | Depends on how the server is run. Docker rotates it (10 MB × 5 files); with systemd the journal's settings decide                      |
| Backups                                                 | Full copies of the database                                                                                                                                                                                                                   | 7 daily, 4 weekly and 6 monthly by default, and no file older than the longest level (6 months)                                        |

The database has no column for IP addresses. Item icons, prices and server
settings hold no personal data. Users are separate: nobody sees another
user's game data in the dashboard. An admin sees usernames, API key names and
the Discord names of linked users, and whoever runs the server has the database file and the backups.

## External services

The server only calls out when the admin turns a source on and sets a
contact (`USER_AGENT_CONTACT`); see
[Optional external sources](self-hosting.md#optional-external-sources). Every
call sends the User-Agent `Fireside/<version> (+<contact>)`, so the service
can reach whoever runs the instance. The plugin never calls these services.

| Service                                                              | When                                                                                                                                                                                                              | What is sent                                                                                                                                                                                 |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [OSRS Wiki Prices](https://prices.runescape.wiki) (`PRICES_ENABLED`) | When an hour of trades is missing and prices are read or an account is logged in, and once a day otherwise. One request per hour of trades, for all items, each hour once: about 24 a day, up to 48 after a pause | The server's IP address and the User-Agent with the contact. **Nothing about you or your accounts**                                                                                          |
| [RuneProfile](https://runeprofile.com) (`RUNEPROFILE_ENABLED`)       | For accounts whose owner turned it on under Settings → OSRS accounts: a few minutes after a session ends, every 6 hours and on **Sync now**                                                                       | The server's IP address, the User-Agent, the account's **current display name** (in the request path), and the instance's RuneProfile API key if one is set. RuneProfile profiles are public |

The server log never contains the display name sent to RuneProfile. No other
service is called.

### Discord

The optional Discord bot (`DISCORD_ENABLED`, off by default; see
[discord.md](discord.md)) keeps one connection to Discord, with the admin's own
bot. Discord sees the server's IP address and the bot's token. The bot's
answers are only visible to the person who asked, and Discord stores them.
They can show your username, your OSRS account names and the channels posts
go to.

- **Links.** A user who links their Discord account (`/fireside link`, or
  `/fireside join`; see [discord.md](discord.md#link-your-discord-account))
  has their Discord user ID stored with their Fireside user, when it was
  linked, and their Discord names: the username (`@handle`) and their name
  in the server (nickname, else display name). The names are updated each
  time they use a command, so admins can see who owns which user: **Settings
  → Users** shows them to admins, and **Settings → Profile** shows the
  username to the user. Nothing else from Discord is stored: no avatars,
  roles or messages. The ID is never shown in the dashboard or sent by the
  API.
- **Link codes** are stored only as a hash, work for 10 minutes and once,
  and are deleted within an hour after they expire.
- **Invites from `/fireside join`** hold the Discord user ID and names of
  the person who asked while the invite is open, so the new user can be
  linked to them. They are removed when the invite is used, replaced or
  revoked, and within an hour after it expires.
  Roles are checked when the command arrives and never stored.
- **Settings → Discord** stores the role IDs the admin chose, not their names.
- **Invite links, reset links and API keys** asked for with `/fireside join`,
  `/fireside reset-password` and `/fireside api-key` are stored like the ones
  from the dashboard (only a hash). Invites and reset links are marked as
  made through Discord; keys are not. The link or key itself passes through
  Discord in the answer.
- **Posts.** A user's choice, per OSRS account, to let the bot post about
  it (off until they turn it on), and the posts waiting to be sent, are
  stored. A waiting post holds what it shows: for a drop the items, their
  GE prices, where it came from and the kill count; for a pet, level, kill
  count, personal best, quest or diary the pet, skills and levels, boss,
  time, quests or diary tiers; and when it happened. The shared weekly
  summary holds only totals for everyone together and the number of
  players, never a user, account or name. An account's own weekly summary
  (only when its user said yes to it) holds that account's numbers for the
  week: play time and the week before's, XP and levels, top skills and
  bosses, boss kills, loot value, drops worth 1M or more and the best drop,
  pets, collection log items, quests and diary tiers. Sent, failed,
  cancelled, expired and skipped posts are deleted after 30 days, and posts
  never sent (the bot was off) 30 days after they were made, also while the
  bot is off. A deactivated user's waiting posts are dropped. Discord keeps the
  posts it got: everyone in the channel sees the account's name (or the
  Discord user, as the admin chose), the drop or milestone and its icon. Posts
  already in Discord stay there when posts are turned off or the user is
  deleted. Where a user turns posts on, they see what the admin chose to
  share (**What is shared**, and `/fireside posts` in Discord). See
  [discord.md](discord.md#posts).
- **Settings → Discord** also stores the routes: channel IDs and names, and
  what each route posts, and the minimum values of drop routes.
- **Emojis.** With **Show skill, boss and coin icons as emojis** on (the
  default), the bot uploads those icons as emojis to its own Discord
  application, and the server stores each emoji's ID and name with the
  icon's hash. Discord keeps the icons until the emojis are deleted: turning
  the switch off deletes them. No data about a player.
- **The log** has no Discord user IDs, names, link codes, tokens, command
  content, channels or post content.

`/fireside unlink` in Discord, **Unlink Discord account** in Settings →
Profile, or deleting the user removes the link and the names.

## Deleting data

- **Your user and everything in it:** **Settings → Profile → Delete my
  account** (asks for your password), or an admin deletes the user under
  **Settings → Users**. This removes all of that user's data, the raw events
  included, at once. It needs login mode: in local mode the only user is the
  admin, who can't be deleted.
- **Raid split nicknames and notes** can be changed or cleared in the raid
  split tracker, and drops you added by hand can be deleted there.
- **Discord link:** unlink in Discord or in **Settings → Profile → Discord**.
- **Discord posts:** turn them off per account in **Settings → Profile →
  Discord** or with `/fireside posts` in Discord; waiting posts are dropped.
  Posts already in Discord stay there; a moderator of the Discord server can
  delete them.
- **RuneProfile:** turning it off for an account stops the lookups and keeps
  what was already fetched; deleting the user removes it.
- **Backups:** deleted data stays in older backups until they age out (6
  months by default). The admin can delete backup files by hand.
- **Server log:** depends on how the server is run (see the table above).
- **On your computer:** delete `.runelite/plugin-data/fireside/` and remove
  the plugin. Revoke its API key under **Settings → API keys**.

There is no way to delete a single OSRS account's data while keeping the
user.
