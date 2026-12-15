# Discord

Fireside can run its own Discord bot in one Discord server, with slash
commands under `/fireside`:

- `/fireside status` checks that the server is up, and whether you're linked.
- `/fireside link` links your Discord account to your Fireside user (see
  [Link your Discord account](#link-your-discord-account)), and
  `/fireside unlink` removes the link.

Commands to join the instance, get a password reset link or an API key, and
posts about your own accounts are on the way.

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

One Discord account links to one Fireside user, and the other way around. To
link another one, unlink first: `/fireside unlink` in Discord or **Unlink
Discord account** in Settings → Profile. After 5 wrong codes, Fireside waits
before it tries more codes from that Discord account (up to 15 minutes). A
deactivated user can't be linked.

## What is sent to Discord

Discord stores what the bot sends. Today that is only the answers to
commands, which only the person who asked can see. Fireside stores the
Discord user ID of linked users, and nothing else from Discord: no names,
roles or messages. See [data-collected.md](data-collected.md#discord).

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
- **`Discord refused the bot token`:** the token is wrong or was reset. Save
  it again and restart. Fireside doesn't retry a refused token.
- **The bot is offline:** Fireside isn't running, the bot is off, or the
  token was refused. The server log says which.
- **"That code doesn't work":** the code was mistyped, already used, more
  than 10 minutes old, or replaced by a newer one. Make a new one in Settings
  → Profile → Discord.
- **The same answer twice, or none:** two instances use the same token (for
  example Docker and `pnpm dev` reading the same `.env`). Turn the bot off in
  one of them.
