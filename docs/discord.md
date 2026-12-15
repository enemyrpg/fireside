# Discord

Fireside can run its own Discord bot in one Discord server, with slash
commands under `/fireside`:

- `/fireside status` checks that the server is up, and whether you're linked.
- `/fireside link` links your Discord account to your Fireside user (see
  [Link your Discord account](#link-your-discord-account)), and
  `/fireside unlink` removes the link.
- `/fireside join` gives you an invite link for a new user of your own, if
  the admin allows it (see [Join through Discord](#join-through-discord)).
- `/fireside reset-password` gives you a link to choose a new password, and
  `/fireside api-key` an API key for the plugin, if the admin allows it (see
  [Password and API keys](#password-and-api-keys)).
- `/fireside posts` turns posts on or off for your own OSRS accounts, and
  shows what the server posts (see [Posts](#posts)).

The bot can also post valuable drops in channels the admin chooses, for the
OSRS accounts whose users turned that on (see [Posts](#posts)).

It is **off by default**. With the settings below left out, Fireside makes no
connection to Discord. Why it works this way: [ADR 0023](decisions/0023-discord-bot-through-one-gateway-module.md).

- **Your own bot.** Every instance uses a Discord application that its
  operator creates. Fireside has no shared bot and no central service.
- **No new way in.** The bot connects out to Discord, like a Discord app on
  your phone. You don't need a public address, a tunnel or an open port, and
  the server keeps listening on `127.0.0.1` only.
- **One server.** The bot only answers in the Discord server you name. It
  doesn't read messages: it only receives the commands people send it.

## 1. Create the application

1. Open the [Discord Developer Portal](https://discord.com/developers/applications)
   and choose **New Application**. Give it a name your members will recognise
   (it becomes the bot's name), accept the terms and choose **Create**.
2. On **General Information**, copy the **Application ID**. It isn't a
   secret.
3. Open **Installation**. Under **Installation Contexts**, clear **User
   Install** and keep **Guild Install**. Set **Install Link** to **None**.
4. Open **Bot**:
   - Turn **Public Bot** off, so only you can add the bot to a server. (If
     Discord refuses, save step 3 first: a public install link needs a public
     bot.)
   - Leave **Presence Intent**, **Server Members Intent** and **Message
     Content Intent** off. Fireside needs none of them.
   - Choose **Reset Token** and copy the token. Discord shows it once. Keep the
     page open for the next section.

## 2. Save the token

Save the token in a file only you can read, in the Fireside folder. Run these
from the Fireside folder, paste the token at the empty line, press Enter,
then Ctrl-D:

```fish
install -d -m 700 secrets
install -m 600 /dev/stdin secrets/discord-token
```

This keeps the token out of your shell history. Check with
`ls -l secrets/discord-token`: it should show `-rw-------` and the user
Fireside runs as (`FIRESIDE_UID` in Docker, default 1000).

Anyone with the token can act as your bot. Never put it in `.env`, a chat, an
issue or a commit. `secrets/` is in `.gitignore`, and backups never contain
the token.

## 3. Add the bot to your server

You need **Manage Server** in the Discord server.

1. In the Developer Portal, open **OAuth2** → **OAuth2 URL Generator**.
2. Under **Scopes**, select `bot` and `applications.commands`.
3. Under **Bot Permissions**, select only **View Channels**, **Send
   Messages**, **Embed Links** and **Attach Files**.
4. Open the generated URL, choose your server and **Authorize**.
5. In Discord, turn on **Developer Mode** (User Settings → Advanced). Then
   right-click the server's name → **Copy Server ID**.

The bot can only post in channels where it has those permissions. Give it
access to the channels you want it in, and nothing more.

## 4. Turn it on

### Without Docker

In `.env`:

```dotenv
DISCORD_ENABLED=true
DISCORD_GUILD_ID=<server ID>
# Optional: read from Discord with the token when left out.
DISCORD_APPLICATION_ID=<application ID>
# Only if the token file isn't secrets/discord-token (relative to the repo root):
# DISCORD_TOKEN_FILE=/path/to/discord-token
```

### With Docker

The token is mounted into the container as a Compose secret, like the tunnel
token. That's in its own file, `docker-compose.discord.yml`, because Compose
won't start Fireside at all when a secret file is missing. Add it in `.env`,
together with the settings above (without `DISCORD_TOKEN_FILE`):

```dotenv
COMPOSE_FILE=docker-compose.yml:docker-compose.discord.yml
```

If you also build the image yourself, list all three:
`docker-compose.yml:docker-compose.build.yml:docker-compose.discord.yml`. If
the token file isn't `secrets/discord-token`, set
`FIRESIDE_DISCORD_TOKEN_FILE` to its path. The file must belong to
`FIRESIDE_UID` (default 1000).

### Check it

Restart Fireside (`docker compose up -d` with Docker). The server log shows
`Discord bot connected`. In Discord, type `/fireside status`: the answer is
only visible to you.

If the log says `Discord bot not started`, it also says why (the token file
is missing, empty or readable by others). The rest of Fireside works as usual
either way.

## Who can use the commands

Fireside checks every command itself. It only answers in the server in
`DISCORD_GUILD_ID`, and it leaves any other server it is added to.

You can also hide commands in Discord: **Server Settings → Integrations →**
your bot. That only changes who sees them, so it's an extra, not a
replacement for the checks in Fireside.

## Link your Discord account

Each user links their own Discord account to their Fireside user, so the bot
knows who is asking.

1. In Fireside: **Settings → Profile → Discord → Link Discord account**. This
   shows a code like `K7MQ-2XZP`. It works once, for 10 minutes, and a new
   code replaces the old one.
2. In the Discord server: type `/fireside link` and enter the code in the
   form that opens. Or paste the whole command the card copies:
   `/fireside link code:K7MQ-2XZP`.
3. The card in Fireside then says when you were linked. `/fireside status`
   shows which user you are linked to.

In **Settings → Users**, admins see the Discord account of every linked
user: the Discord logo and their name in the server, with the `@username`
when you hover over it. Fireside keeps the names Discord sends with each
command, so they follow renames the next time the person uses the bot. For
links made before Fireside kept names, the label says "Discord" until then.

One Discord account links to one Fireside user, and the other way around. To
link another one, unlink first: `/fireside unlink` in Discord or **Unlink
Discord account** in Settings → Profile. After 5 wrong codes, Fireside waits
before it tries more codes from that Discord account (up to 15 minutes). A
deactivated user can't be linked.

## Join through Discord

Members of your Discord server can make their own Fireside user, without you
making an invite for each of them. It is off until you choose who may use it.

**Settings → Discord** (admin only) shows whether the bot is connected, and
has the settings for `/fireside join`:

- **Who can use `/fireside join`:**
  - **Only these roles** (the default): members with at least one of the
    roles you turn on. The list comes from Discord, so the bot must be
    connected to change it. With no role on, nobody can join.
  - **Everyone in the server:** anyone who can get into your Discord server
    can make a user. Only use this in a server where you know everyone.
- **Link works for:** 1 day (the default), 3 days or 7 days.
- **New users can create API keys:** on by default, so they can set up the
  plugin themselves.

It also needs login mode (a password is set) and `PUBLIC_URL`, because the
link points there. Without them the bot answers that joining isn't turned on.

How it works for the member:

1. They type `/fireside join`. Fireside checks their roles in Discord at that
   moment, every time.
2. The answer, only visible to them, has an invite link and when it stops
   working. It works once.
3. They open the link, choose a username and password, and have a member
   user. It is linked to their Discord account at once, so they can skip
   [Link your Discord account](#link-your-discord-account).

The usual limits still apply: `MAX_USERS`, and at most 20 open invites. Each
Discord account has at most one open invite: asking again replaces the old
link. After 3 links in an hour, the bot asks them to wait. Someone who is
already linked gets the name of their user instead of a link.

The invites show up in **Settings → Users** as "Invite from Discord", and you
can revoke them there like any other invite. Used ones stay under **Used,
expired and revoked**, with the user they made. A user who joined through
Discord has the same rights as any other member.

Taking a role away later doesn't remove anyone's user. Deactivate or delete
the user in Settings → Users if needed.

## Password and API keys

Two commands help a linked user with their own user, never anyone else's.

**`/fireside reset-password`** answers with a link to choose a new password,
only visible to you. It works once, for 1 hour (links from the dashboard
work for 24), and asking again replaces the earlier link. With two-factor
authentication on, the link also asks for a code from your authenticator app,
so Discord alone is not enough to take over your user. For the same reason,
an admin only gets a link with two-factor authentication on; without it, use
the dashboard or `pnpm cli users set-password`. It needs login mode and
`PUBLIC_URL`, and a deactivated user gets no link.

**`/fireside api-key`** is **off by default**. The admin turns it on in
**Settings → Discord**. It opens a form for the key's name (filled in with
"Discord" and the date), then shows the key once, only to you. The same
rules apply as in the dashboard: your user must be allowed to create keys,
and has at most 10 active keys. The key passes through Discord's servers, so
revoke it in **Settings → API keys** if anyone else may have seen it.

An answer with a reset link or a key has an **I've copied it** button. Press
it and the bot deletes the message at once; otherwise the bot deletes it
after 5 minutes. Deleting the message doesn't end the link: it still works
until it is used or its hour is up.

Each Discord account gets at most 3 reset links and 3 keys an hour. Both show
up for the admin like the ones from the dashboard: reset links in **Settings
→ Users** as "by <user> via Discord", keys under the user's API keys.

## Posts

The bot can post valuable drops in the Discord server. Two choices decide
what is posted, and both are needed. Why: [ADR 0025](decisions/0025-discord-posts-only-with-consent.md).

**The admin chooses where.** In **Settings → Discord** → **Posts**, add a
route: a text channel (the list comes from Discord) and a minimum value. A
drop is posted when one item in it is worth at least that much (quantity ×
the GE price the plugin sent with the drop, like the value filter in the
dashboard), so 50 cheap items never add up to a valuable drop. You can have
up to 10 routes, for example `#drops` from 1M and `#big-drops` from 50M; a
drop goes to every route it qualifies for. **Send test message** checks that
the bot may post in the channel: give it **View Channel**, **Send Messages**,
**Embed Links** and **Attach Files** there.

**Each user chooses which accounts.** In **Settings → Profile** → **Discord**
→ **Posts in Discord**, a user turns posts on for each of their own OSRS
accounts. It is off for every account until its user turns it on; an admin
can't do it for them. Turning it off drops the posts still waiting. Posts
already in Discord stay there.

**Users see what is shared.** Above the switches, **What is shared** shows
what the admin chose, read-only: each route that is on (type, minimum value
and channel name, never channel IDs), which name posts show, and whether
late drops are posted. Users only choose yes or no per account.

**`/fireside posts` in Discord** does the same for a linked user. Without
options it answers with a message only they see: what is shared, the status
of each of their accounts, a menu to choose an account (or "All accounts"
when they have several), and **Turn on** and **Turn off**; a button that
would change nothing is greyed out. The menu only lists their own accounts,
every press checks the account again, and it stops working after 15
minutes. The quick form `/fireside posts account:<account> enabled:on|off`
does it in one go: `account` suggests their own accounts (and "All
accounts"), and can be left out with only one account. Without `enabled`,
it opens the menu with that account (or all of them) already chosen. A change made in Discord is the same change as in the
dashboard, with the same audit entry (`discord.posts.update`).

What a post looks like: an embed with the account's current OSRS name at
the top, the item as the title and its value, where the drop came from and
the kill count below it, for example "**2.85M** from Vorkath · KC 412", and
when it happened. A drop with several items worth the minimum is titled
"Twisted bow + 1 more" and lists each item (most valuable first, with
quantity and value) and the total. A unique from a raid's chest (a "purple"
from Chambers of Xeric, Theatre of Blood or Tombs of Amascut) is purple and
says "raid purple"; other drops are orange. Loot from another player says
"a player", never a name. The admin chooses the name in posts: the OSRS
name (default), the Discord user as a mention, or both (the name at the
top, the mention below the title). A mention never pings anyone, and
without a link the OSRS name is shown.

**Icons.** The item's icon is attached when the server has it (icons come
from your users' RuneLite, see [ADR 0015](decisions/0015-icons-from-the-users-client.md)).
When it doesn't, the post waits up to 2 minutes for the plugin to upload it,
then goes without. The icon is shown 2–3 times its size, with sharp
pixels, so it doesn't look lost in the corner of the post.

**When drops are posted.** Only when a new drop arrives from the plugin. A
`rebuild`, `reprocess` or restart never posts anything, and a drop is never
posted twice. The plugin keeps what it collects while the server is away and
sends it later; drops more than 6 hours old when they arrive are skipped.
The admin can turn **Skip drops older than 6 hours** off to post them too,
with the time they happened. Posts wait while the bot isn't connected; with
skipping on, a post still waiting 6 hours after the drop is dropped.

**When a post fails.** The bot tries again after 30 seconds, 2, 10 and 30
minutes, then gives up. When Discord refuses (no access to the channel, or
the channel is gone), it gives up at once. **Settings → Discord** shows how
many posts are waiting and why the last one failed. Finished posts are
deleted after 30 days.

## What is sent to Discord

Discord stores what the bot sends: the answers to commands, which only the
person who asked can see, and posts. Answers can hold an invite link, a
password reset link or an API key; the bot deletes answers with a reset link
or a key after 5 minutes, or when you press **I've copied it**. Posts show
valuable drops of the accounts whose users turned posts on (with the item
icon), to everyone in the channel. Fireside stores the
Discord user ID and names (username and server name) of linked users, and of
people with an open invite from `/fireside join`. Nothing else from Discord
is stored: no avatars, roles or messages. Roles are checked when a command
arrives and never stored. See [data-collected.md](data-collected.md#discord).

With the bot on, the default instance text on `/about` tells your users this.
If you have written your own instance text (Settings → Server), add it there
yourself.

## Change the token

If the token may have leaked, or as routine:

1. In the Developer Portal: **Bot** → **Reset Token**. The old token stops
   working at once.
2. Save the new one over the old file, as in [section 2](#2-save-the-token).
3. Restart Fireside.

## One bot per instance

Use a separate application for every Fireside instance, also for a test
instance. Two instances with the same token both receive the same commands
and get in each other's way.

## Troubleshooting

- **The commands don't show up:** check that `DISCORD_GUILD_ID` is the server
  you're in, and that the bot was added with the `applications.commands`
  scope. Discord can take a moment to update the command list; restart the
  Discord app if they still don't show.
- **"The application did not respond":** Fireside isn't running, or it isn't
  connected. Check the server log for lines that start with `Discord`.
- **Nothing is posted:** check that a route is on and its minimum is low
  enough, that the user turned posts on for the account in Settings →
  Profile, and **Send test message**. Old drops are skipped (see
  [Posts](#posts)).
- **`Discord answered 403`** on a post or test message: the bot may not post
  in that channel. Give it the permissions in [Posts](#posts).
- **`Discord refused the bot token`:** the token is wrong or was reset. Save
  it again and restart. Fireside doesn't retry a refused token.
- **The bot is offline:** Fireside isn't running, the bot is off, or the
  token was refused. The server log says which.
- **"That code doesn't work":** the code was mistyped, already used, more
  than 10 minutes old, or replaced by a newer one. Make a new one in Settings
  → Profile → Discord.
- **"Joining through Discord isn't turned on":** set a password (login
  mode) and `PUBLIC_URL`, and restart.
- **"You don't have a role that can join":** turn on one of their roles in
  Settings → Discord, or give them one of the chosen roles in Discord. A role
  the bot can't see (managed by an integration) can't be chosen.
- **No roles to choose from:** the bot isn't connected. Settings → Discord
  shows why.
- **The same answer twice, or none:** two instances use the same token (for
  example Docker and `pnpm dev` reading the same `.env`). Turn the bot off in
  one of them.
