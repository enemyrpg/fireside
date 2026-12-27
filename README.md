<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo/fireside-wordmark-dark.svg">
    <img src="assets/logo/fireside-wordmark.svg" alt="Fireside" height="72">
  </picture>
</h1>

<p align="center">
  A self-hosted tracker for Old School RuneScape.<br>
  Your own data, on your own server, on your own dashboard.
</p>

<p align="center">
  <a href="https://github.com/enemyrpg/fireside-plugin"><img src="https://img.shields.io/badge/RuneLite_plugin-enemyrpg%2Ffireside--plugin-181717?logo=github" alt="The RuneLite plugin on GitHub: enemyrpg/fireside-plugin"></a>
  <a href="https://fireside.tools"><img src="https://img.shields.io/badge/website-fireside.tools-f0803c" alt="Website: fireside.tools"></a>
  <a href="https://github.com/enemyrpg/fireside/actions/workflows/ci.yml"><img src="https://github.com/enemyrpg/fireside/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status on main"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a>
</p>

<p align="center">
  <a href="#quick-start-docker">Quick start</a> ·
  <a href="#plugin-setup">Plugin setup</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="#privacy">Privacy</a>
</p>

![Home: this week's numbers, the latest sessions and drops, net worth and the activity calendar](docs/screenshots/home.png)

## What it is

A RuneLite plugin collects your own data (sessions, screen time, XP, loot,
kill counts, raids, bank, quests, diaries, pets) for one or more accounts and
sends it to a Fireside server, which shows it on your own dashboard.

You run the server yourself, on your own computer, or a friend you trust runs
one for a few people. Each instance can have several users, who join by
invite only, and each user only sees their own accounts. There is no public
or central Fireside service.

Fireside has two parts, in two repositories:

| Part                 | Repository                                                     | What it does                                                      |
| -------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------- |
| Server and dashboard | this one                                                       | Receives the data, stores it in SQLite and shows it in a browser  |
| RuneLite plugin      | [fireside-plugin](https://github.com/enemyrpg/fireside-plugin) | Collects the data in your game client and sends it to your server |

## Features

- **Activity:** sessions with world hops and AFK periods, screen time per day
  and week, and a weekly summary.
- **Progress:** XP and levels over time, quests and achievement diaries.
- **Collections:** loot and kill counts with personal bests, raids (purples,
  completions, best times and a split tracker), pets, and the collection log
  (optional, through RuneProfile).
- **Bank:** the bank as the game shows it, potion storage, what you carry,
  and net worth over time (optionally at current prices from the OSRS Wiki).
- **Accounts and devices:** several OSRS accounts per user, a phone layout,
  and installation as an app.
- **Running it:** login with optional two-factor authentication, invites, API
  keys per computer, daily backups, and an optional
  [Discord bot](docs/discord.md).

## Screenshots

Simulated data from `pnpm seed`, with placeholder icons. Real item, skill and
boss icons only ever come from your own game client, into your own database.

| Sessions                                                                                       | Bank                                                                                                             |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| ![Sessions: the list per day with the chosen session beside it](docs/screenshots/sessions.png) | ![Bank: net worth, the bank tabs as in the game, what is carried and value over time](docs/screenshots/bank.png) |

| Raids                                                                                                            | On a phone                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| ![Raids: your share of the loot and a card per raid with completions and best times](docs/screenshots/raids.png) | ![Home on a phone: this week, the latest events and the tab bar at the bottom](docs/screenshots/home-mobile.png) |

## Quick start (Docker)

You need Linux with Git, Docker Engine and the Compose plugin. **New to this?**
The [installation guide](docs/self-hosting.md#install-with-docker) goes through
every step, with the packages to install on Debian, Ubuntu, Fedora, Arch and
openSUSE. It also covers running
[without Docker](docs/self-hosting.md#install-without-docker).

```sh
git clone https://github.com/enemyrpg/fireside.git
cd fireside
mkdir -p data                 # must exist before the first start
cp .env.example .env          # then set TZ in .env to your own time zone
docker compose up -d          # downloads the image and starts it
docker compose ps             # "healthy" after a few seconds
```

If `id -u` doesn't say `1000`, also set `FIRESIDE_UID` and `FIRESIDE_GID` in
`.env`. The image is `ghcr.io/enemyrpg/fireside` (linux/amd64 and
linux/arm64), pinned in `docker-compose.yml` to the release your checkout is
on.

Open `http://127.0.0.1:3100`. Fireside starts in local mode: no login, and
it only answers on this machine. Create an API key for the plugin under
**Settings → API keys**, or with
`docker compose exec fireside fireside keys create "Gaming PC"`.

Next: [turn on login](docs/self-hosting.md#local-mode-and-login-mode) before
you invite anyone or reach the dashboard from outside. Another port,
every setting, backups and upgrades are in
[docs/self-hosting.md](docs/self-hosting.md).

## Plugin setup

1. In RuneLite, open the **Plugin Hub** (the wrench icon), search for
   **Fireside** and install it. The plugin is submitted to the Plugin Hub and
   waiting for review; until it is accepted, build it from
   [fireside-plugin](https://github.com/enemyrpg/fireside-plugin).
2. In the plugin's settings, set **Server URL** to the server's address
   without `/api/v1`: `http://127.0.0.1:3100` for a server on the same
   computer, or the `https://` address you were given. From plugin 0.2.0,
   plain `http` to another computer is refused.
3. Paste your **API key** and turn on **Send data**. Nothing is sent before
   that.
4. The plugin's side panel shows the connection: **Connected**, retrying, or
   what's wrong (invalid key, wrong URL, server too old).

Under **Data** in the settings you can turn off each kind of data. What each
one sends: [docs/data-collected.md](docs/data-collected.md).

## Documentation

Running Fireside:

| Guide                                                  | What it covers                                                                                       |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| [Self-hosting](docs/self-hosting.md)                   | Docker and systemd, settings, users, invites, API keys, two-factor authentication, backups, upgrades |
| [Remote access with Cloudflare Tunnel](docs/tunnel.md) | Reach the dashboard from your phone, and let friends' plugins send to your server                    |
| [Discord bot](docs/discord.md)                         | Your own bot in your Discord server, with `/fireside` commands                                       |
| [What data Fireside collects](docs/data-collected.md)  | What the plugin sends, what the server stores, and how to delete it                                  |
| [Legal notes](docs/legal.md)                           | Jagex's rules, the Plugin Hub, external sources and licenses                                         |

For developers: [architecture](docs/architecture.md), [API](docs/api.md),
[dashboard design](docs/design.md) and [decisions](docs/decisions/README.md).
What changed in each release is in the [changelog](CHANGELOG.md).

## Privacy

Fireside only handles your own data. The plugin sends it to the server you
set in its settings and nowhere else, and only once you have set a server URL
and an API key and turned sending on. Other players' names are never sent.
The server listens on `127.0.0.1` by default, collects no telemetry, and
makes no external calls unless its admin turns on an optional source. You can
delete your user and all its data under **Settings → Profile**. The details
are in [docs/data-collected.md](docs/data-collected.md).

## Contributing

Fireside is a hobby project. Issues and pull requests are welcome, but there
is no guaranteed support. To work on the server or the dashboard you need
Node.js 26 and pnpm:

```fish
pnpm install
cp .env.example .env
pnpm dev        # server and dashboard in watch mode
```

The rest (commands, tests, seed data, how to open a pull request) is in
[CONTRIBUTING.md](CONTRIBUTING.md). Security problems go through
[SECURITY.md](SECURITY.md), not issues.

## Licenses

- This repository (server, dashboard, shared code and the Fireside logo):
  [MIT](LICENSE).
- [fireside-plugin](https://github.com/enemyrpg/fireside-plugin), the RuneLite
  plugin: BSD-2-Clause.
- Game data generated from the
  [Old School RuneScape Wiki](https://oldschool.runescape.wiki/), once it is
  added in `shared/gamedata/`, will be licensed under
  [CC BY-NC-SA 3.0](https://creativecommons.org/licenses/by-nc-sa/3.0/), not
  MIT, with attribution to the wiki and its own LICENSE file.

See [docs/legal.md](docs/legal.md) for details.

## Disclaimer

Created using intellectual property belonging to Jagex Limited under the terms
of Jagex's Fan Content Policy. This content is not endorsed by or affiliated
with Jagex.
