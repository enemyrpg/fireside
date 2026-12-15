# 0023. Discord bot through one gateway module

- **Date:** 2026-12-15
- **Status:** Accepted

## Context

An optional Discord bot will let users join an instance, get a password
reset link or an API key, and turn posts about their own accounts on and off,
with slash commands in one Discord server. It can also post achievements to
channels the admin chooses.

Discord delivers slash commands either over a gateway connection the bot
opens (a WebSocket out) or to a public HTTPS endpoint (requests in). An
endpoint would need a public address and a new way into the server, which
goes against [0005](0005-security-defaults.md) and
[0012](0012-remote-access-through-cloudflare-tunnel.md), and wouldn't work for
an instance without a tunnel.

The bot doesn't fit [0014](0014-external-calls-through-one-module.md). That
client only sends `GET` requests to one origin, with our own User-Agent and
`USER_AGENT_CONTACT`. The bot keeps a WebSocket open, sends `POST` requests
with attachments (item icons), and Discord requires its own User-Agent format
(`DiscordBot (url, version)`).

## Decision

- **Gateway only.** The bot connects out to Discord and never listens. The
  server keeps binding to `127.0.0.1`. Only the `Guilds` intent is used: no
  privileged intents, and no reading of messages.
- **One module.** All Discord traffic goes through
  `server/src/discord/client.ts`. It is built on `@discordjs/core`,
  `@discordjs/ws` and `@discordjs/rest` (plain JavaScript, no native
  modules). ESLint bans those packages and `ws` everywhere else in `server/`,
  in addition to the bans from 0014. `client.ts` imports them with an
  `eslint-disable` comment that gives the reason.
- **Off by default.** Nothing connects unless `DISCORD_ENABLED=true`, a token
  file (`DISCORD_TOKEN_FILE`, mode `0600`, never in `.env` or the environment)
  and `DISCORD_GUILD_ID` are set. `USER_AGENT_CONTACT` isn't needed: the bot
  token already identifies the instance to Discord.
- **One guild.** Commands are registered as guild commands in
  `DISCORD_GUILD_ID` only. Interactions from anywhere else are refused.
- **Every instance has its own bot.** Each operator creates a private
  application (Public Bot off). The code never names a shared bot,
  application or server ([discord.md](../discord.md)).
- **Logs** never contain the token, command options or anything secret.
  Tests use a fake client and never reach Discord.

## Consequences

- An instance without the Discord settings makes no connection, as before.
- With Discord on, the server holds one long-lived outbound connection. If
  Discord is down or refuses the token, the rest of the server keeps working.
- Discord stores whatever the bot posts. What can be posted, and users'
  consent, are covered in [data-collected.md](../data-collected.md) and
  [legal.md](../legal.md) when posting is added.
- The Discord libraries add about 20 MB to the Docker image.
- A second outbound connection type is now allowed. Any further one needs its
  own decision.
