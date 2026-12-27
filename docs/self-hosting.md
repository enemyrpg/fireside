# Self-hosting Fireside

This guide takes you from an empty Linux machine to a running Fireside server
that your RuneLite plugin sends data to. You don't need to know Docker or
Node.js beforehand. The second half is a reference for settings, users,
backups and upgrades, to look things up in later.

**Install**

1. [Before you start](#before-you-start)
2. [Install with Docker](#install-with-docker) (recommended)
3. [Install without Docker](#install-without-docker)
4. [Connect the plugin](#connect-the-plugin)
5. [What to do next](#what-to-do-next)
6. [Troubleshooting](#troubleshooting)

**Reference**

1. [Docker in detail](#docker-in-detail)
2. [Configuration](#configuration)
3. [Local mode and login mode](#local-mode-and-login-mode)
4. [Users and invites](#users-and-invites)
5. [API keys](#api-keys)
6. [Two-factor authentication](#two-factor-authentication)
7. [Autostart](#autostart)
8. [Backups and restore](#backups-and-restore)
9. [Upgrading](#upgrading)
10. [Moving to another machine](#moving-to-another-machine)
11. [Remote access](#remote-access)
12. [Installing on a phone](#installing-on-a-phone)
13. [Optional external sources](#optional-external-sources)

## Before you start

You need:

- **A Linux machine** (amd64 or arm64). The simplest is the computer you play
  on. If the server runs on another machine, the dashboard and the plugin
  can't reach it until you set up [remote access](#remote-access).
- **A user that can use `sudo`**, to install packages.
- **RuneLite** on the computer you play on.

**Choose one way to run it.** Both give you the same Fireside.

|                        | With Docker (recommended)              | Without Docker                           |
| ---------------------- | -------------------------------------- | ---------------------------------------- |
| You install            | Git, Docker Engine, the Compose plugin | Git, Node.js 26, pnpm                    |
| Fireside itself        | Downloaded ready to run                | Built on your machine                    |
| Starts at boot through | Docker                                 | A systemd user service                   |
| Choose it if           | You just want it to run                | You already use Node.js, or avoid Docker |

Run the commands in a terminal, one line at a time. They work in both bash and
fish. Lines that start with `sudo` ask for your password.

> [!NOTE]
> Rootless Docker is not supported: its host network is not the real host's.
> On Docker Desktop (macOS, Windows) host networking is untested. Podman is
> untested too.

## Install with Docker

### 1. Install Git and Docker

Find your distribution and run its commands. They use the distribution's own
packages. Already have Docker? Skip to the check below.

**Debian 13, Raspberry Pi OS (64-bit, based on Debian 13)**

```sh
sudo apt update
sudo apt install git docker.io docker-compose
```

**Ubuntu 24.04 and 26.04, Linux Mint 22**

```sh
sudo apt update
sudo apt install git docker.io docker-compose-v2
```

**Fedora**

```sh
sudo dnf install git moby-engine docker-compose
```

**Arch Linux, CachyOS, EndeavourOS, Manjaro**

```sh
sudo pacman -Syu git docker docker-compose
```

**openSUSE Tumbleweed**

```sh
sudo zypper install git docker docker-compose
```

**Debian 12, or another distribution:** follow Docker's own guide for
[Docker Engine](https://docs.docker.com/engine/install/), which includes the
Compose plugin, and install `git` with your package manager. (Debian 12's own
`docker-compose` package is too old.)

Then, on every distribution, start Docker now and at every boot, and let your
user run it without `sudo`:

```sh
sudo systemctl enable --now docker.service
sudo usermod -aG docker $USER
```

**Log out and in again** (or restart the machine), so the new group applies.

> [!NOTE]
> Members of the `docker` group can control the whole machine, like `root`.
> Only add users you trust with that. If you'd rather not, skip `usermod` and
> write `sudo docker` wherever this guide says `docker`.

**Check it.** Both commands must answer without an error, and Compose must be
version 2.24 or newer:

```sh
docker info
docker compose version
```

### 2. Download Fireside

```sh
git clone https://github.com/enemyrpg/fireside.git
cd fireside
mkdir -p data
cp .env.example .env
```

This makes a folder called `fireside`. Run every later command in this guide
from inside it. `data` will hold your database, and `.env` your settings. Make
`data` yourself, as here: otherwise Docker creates it owned by `root`, and
Fireside can't write to it.

### 3. Set your time zone and user

Open `.env` in a text editor, for example with `nano .env`.

- **`TZ`** decides when a day and a week start. The example file has
  `Europe/Oslo`: change it to your own zone, such as `Europe/London` or
  `America/New_York`. `timedatectl` shows yours.
- **`FIRESIDE_UID` and `FIRESIDE_GID`** are the user Fireside runs as. Run
  `id -u` and `id -g`. If both say `1000`, which is usual, leave them alone.
  Otherwise remove the `#` in front of the two lines and fill in your numbers.

Everything else can stay as it is. All settings are explained under
[Configuration](#configuration).

### 4. Start it

```sh
docker compose up -d
docker compose ps
```

The first start downloads the image. `STATUS` should say `healthy` after a few
seconds. If it says `Restarting`, see [Troubleshooting](#troubleshooting).

Now open **<http://127.0.0.1:3100>** in a browser on the same machine. You
should see an empty dashboard.

Fireside now starts by itself whenever the machine does. Go on to
[Connect the plugin](#connect-the-plugin).

## Install without Docker

### 1. Install Git, Node.js 26 and pnpm

Fireside needs **Node.js 26**. Some distributions only have older versions,
so the commands for them add the package repository from
[NodeSource](https://github.com/nodesource/distributions). The `curl` line
runs NodeSource's setup script as `root`; open the address in a browser first
if you want to read it.

**Debian 13, Ubuntu 24.04 and 26.04**

```sh
sudo apt update
sudo apt install git curl ca-certificates
curl -fsSL https://deb.nodesource.com/setup_26.x | sudo bash -
sudo apt install nodejs
sudo npm install -g --allow-scripts=pnpm pnpm
```

**Fedora 45**

```sh
sudo dnf install git nodejs26 nodejs26-bin nodejs26-npm-bin
sudo npm install -g --allow-scripts=pnpm pnpm
```

**Fedora 44**

```sh
sudo dnf install git
curl -fsSL https://rpm.nodesource.com/setup_26.x | sudo bash -
sudo dnf install nodejs
sudo npm install -g --allow-scripts=pnpm pnpm
```

**Arch Linux, CachyOS, EndeavourOS**

```sh
sudo pacman -Syu git nodejs pnpm
```

**openSUSE Tumbleweed**

```sh
sudo zypper install git nodejs26 pnpm
```

**Another distribution, or a Node.js version manager:** any Node.js 26 works.
With [fnm](https://github.com/Schniz/fnm), run `fnm install 26`, `fnm use 26`
and `npm install -g --allow-scripts=pnpm pnpm`.

`--allow-scripts=pnpm` lets pnpm finish its own installation; npm blocks that
step by default. You don't need a compiler.

**Check it.** The first command must show `v26` and a version, the second any
version:

```sh
node --version
pnpm --version
```

### 2. Download and build Fireside

```sh
git clone https://github.com/enemyrpg/fireside.git
cd fireside
cp .env.example .env
pnpm install
pnpm build
```

This makes a folder called `fireside`. Run every later command in this guide
from inside it. pnpm may first download the exact pnpm version Fireside uses.

Open `.env` in a text editor, for example with `nano .env`, and change `TZ`
from `Europe/Oslo` to your own time zone. It decides when a day and a week
start. Everything else can stay as it is
([Configuration](#configuration)).

### 3. Start it

```sh
./scripts/systemd/install.sh
loginctl enable-linger $USER
```

The first command installs Fireside as a service for your user and starts it.
The second makes it start at boot instead of when you log in. More about the
service: [Autostart](#systemd).

```sh
systemctl --user status fireside
```

should say `active (running)`. Now open **<http://127.0.0.1:3100>** in a
browser on the same machine. You should see an empty dashboard.

## Connect the plugin

1. **Make an API key.** In the dashboard: **Settings → API keys**. Give it a
   name, such as "Gaming PC", and copy the key. It is shown only once.
2. **Install the plugin** in RuneLite, as described in the
   [README](../README.md#plugin-setup).
3. **In the plugin's settings,** set **Server URL** to
   `http://127.0.0.1:3100`, paste the **API key** and turn on **Send data**.
4. **Log in to the game.** The plugin's side panel says **Connected**, and
   your account shows up in the dashboard.

After that, the plugin sends data at login, at logout and at most once an hour
in between. **Sync now** in its panel sends at once.

**No browser on the server?** Make the key in the terminal instead
([Running commands](#running-commands)):

```sh
docker compose exec fireside fireside keys create "Gaming PC"   # with Docker
pnpm cli keys create "Gaming PC"                                # without Docker
```

## What to do next

- **Copy your backups to another disk.** Fireside backs itself up every day,
  but onto the same disk ([Copying backups elsewhere](#copying-backups-elsewhere)).
- **Set a password** if others use the machine, and always before you open the
  dashboard to the outside ([Local mode and login mode](#local-mode-and-login-mode)).
- **Use it from your phone, or invite friends:** set up
  [remote access](#remote-access).
- **Keep it up to date:** [Upgrading](#upgrading).

### Running commands

Some tasks, such as setting a password from the terminal, use Fireside's
command-line tool. This guide writes those commands as `pnpm cli …`. **With
Docker, write `docker compose exec fireside fireside …` instead:**

| Without Docker                      | With Docker                                                      |
| ----------------------------------- | ---------------------------------------------------------------- |
| `pnpm cli keys list`                | `docker compose exec fireside fireside keys list`                |
| `pnpm cli users set-password admin` | `docker compose exec fireside fireside users set-password admin` |
| `pnpm cli backup`                   | `docker compose exec fireside fireside backup`                   |

The one exception is `restore`, which needs the server stopped
([Restore](#restore)). Each command prints the database it uses.

## Troubleshooting

Start with the log. It usually says what is wrong:

```sh
docker compose logs fireside             # with Docker
journalctl --user -u fireside -n 50      # without Docker
```

**`permission denied` for `docker.sock`.** Your user isn't in the `docker`
group yet. Run the `usermod` command in
[step 1](#1-install-git-and-docker), then log out and in again.

**`unable to open database file`, and the container keeps restarting.**
Fireside can't write to the `data` folder. Compare its owner with your user:

```sh
ls -ldn data      # the two numbers after the link count are the owner and group
id -u
id -g
```

- If `data` belongs to `0` (root), Docker created it. Take it over with
  `sudo chown -R $(id -u):$(id -g) data`.
- If it belongs to you, but your numbers aren't `1000`, set `FIRESIDE_UID` and
  `FIRESIDE_GID` in `.env` ([step 3](#3-set-your-time-zone-and-user)).
- If both are right and your system uses SELinux (Fedora), it may be blocking
  the folder. Allow containers to use it with
  `sudo chcon -Rt container_file_t data`.

Then run `docker compose up -d` again.

**`EADDRINUSE: address already in use 127.0.0.1:3100`.** Another program
already uses the port: another Fireside (Docker, the systemd service or
`pnpm dev`) or something else. Find it with `ss -tlnp | grep :3100`. Then stop
it, or [choose another port](#changing-the-port).

**"Fireside is already running on …".** Another server uses the same data
folder ([One server per database](#one-server-per-database)). Stop that one,
or give this one its own folder: `FIRESIDE_DATA_PATH` with Docker, `DATA_DIR`
without.

**The server stops at once with a list of problems.** A value in `.env` is
invalid. The log names each one ([Configuration](#configuration)).

**The dashboard answers `403`, or doesn't open from another computer.** That
is on purpose: it only answers on the machine it runs on. See
[Remote access](#remote-access).

**`pnpm: command not found`, or an `Unsupported engine` warning.** Node.js or
pnpm is missing or too old. Repeat
[step 1](#1-install-git-nodejs-26-and-pnpm) and its check. With fnm or nvm,
pnpm is installed separately for each Node.js version, so install it again
after you switch.

## Docker in detail

Docker reads `TZ`, `LOCALE`, `LOG_LEVEL`, the backup settings, `PUBLIC_URL`,
`TRUSTED_PROXY`, `MAX_USERS`, the external source settings and the Discord
settings from `.env`. After a change, run `docker compose up -d`.

> [!IMPORTANT]
> **Docker ignores `HOST`, `PORT`, `DATA_DIR` and `BACKUP_DIR` in `.env`.**
> `docker-compose.yml` sets them for the container (`127.0.0.1`,
> `FIRESIDE_PORT`, `/data` and `/data/backups`). To change the port or the
> data folder in Docker, set the `FIRESIDE_*` variables instead
> ([Docker settings](#docker-settings)).

### The image

`docker-compose.yml` runs the release image from the GitHub Container
Registry, `ghcr.io/enemyrpg/fireside`, for linux/amd64 and linux/arm64. The
tag in `docker-compose.yml` is the version of the release your checkout is
on, so the code and the image always match; each release moves it. Every
release is also tagged `<major>.<minor>` (e.g. `0.5`) and `latest`, for use
outside this repo.

Each image has a build provenance attestation from the workflow that built
it. To check where an image came from:

```sh
gh attestation verify oci://ghcr.io/enemyrpg/fireside:<version> -R enemyrpg/fireside
```

### Building the image yourself

To run your own changes, or not to pull from GHCR, build the image from the
checkout with `docker-compose.build.yml`. Add it to `.env`, so every
`docker compose` command uses it:

```sh
# .env
COMPOSE_FILE=docker-compose.yml:docker-compose.build.yml
```

```sh
docker compose up -d --build
```

The built image is tagged `fireside:local` (`FIRESIDE_LOCAL_IMAGE`). Without
`COMPOSE_FILE`, the next `docker compose up -d` goes back to the release
image.

### Changing the port

**With Docker**, set `FIRESIDE_PORT` in `.env`. It is the only port variable
Compose reads: `PORT` is ignored in Docker.

```sh
# .env
FIRESIDE_PORT=3110
```

```sh
docker compose up -d
```

**Without Docker**, set `PORT` in `.env` and run
`systemctl --user restart fireside`.

The dashboard and the plugin's server URL are then `http://127.0.0.1:3110`.
With the tunnel, also change the route's Service URL in Cloudflare
([docs/tunnel.md](tunnel.md#add-the-route)).

### Why host networking

The dashboard only answers requests made on the machine it runs on (see
[Local mode and login mode](#local-mode-and-login-mode)). With a normal
published port, the server would see the Docker bridge address and answer
`403`. So the container uses `network_mode: host` and always listens on
`127.0.0.1`. Nothing on your network can reach it.

The trade-off: the container shares the host's network instead of getting
its own. To make up for that, it runs as a non-root user with all
capabilities dropped, `no-new-privileges` and a read-only file system.

### The data folder is private

The database, its backups and the two-factor key hold every user's password
hashes and game data. At every start the server makes the data folder and
its backups folder readable by their owner only: folders `0700`, the
server's own files `0600`, including files that were there before. The log
says how many paths it changed (`File permissions: …`). If a path belongs to
someone else, the server can't change it: it logs a warning and runs anyway.

On the host, `./data` can then only be opened by the user in `FIRESIDE_UID`.
Set `FIRESIDE_UID` and `FIRESIDE_GID` to your own user (`id -u`, `id -g`) to
list the folder and copy backups without `sudo`. Another user on the machine,
or a backup tool running as another user, can't read it.
`docker compose exec fireside fireside …` runs as the same user.

### Logs

The server logs to stdout. `docker-compose.yml` rotates the container's log
(`json-file`, 10 MB × 5 files), so Docker doesn't keep it forever. A change
to that setting applies when the container is recreated
(`docker compose up -d`). With systemd, the journal decides how long logs are
kept: set `SystemMaxUse=` and `MaxRetentionSec=` in `journald.conf`.

The log only holds IP addresses for security events: failed logins, wrong
codes, rejected links, IPs blocked for requests without a valid API key, and
too many attempts. See [What data Fireside collects](data-collected.md).

### Docker and `pnpm dev` at the same time

Only one server can use a data folder at a time
([One server per database](#one-server-per-database)). Docker ignores
`DATA_DIR` and `PORT` in `.env`, so they can be the development values while
Docker keeps the real database in `./data` on 3100:

```sh
# .env
DATA_DIR=./data-dev
PORT=3101
```

### A second instance in another clone

To try a branch or a new version next to your real instance, use a second
clone with its own settings, and mind two things Docker shares between
clones:

- **The project name.** Compose names containers and networks after the
  folder, so two clones in folders with the same name (e.g. `~/a/fireside`
  and `~/b/fireside`) are the same project, and `docker compose up` in one
  replaces the other's container. Clone into a folder with another name, or
  set `COMPOSE_PROJECT_NAME=fireside-test` in the second clone's `.env`.
- **The image, if you build it.** With the release image, both clones use
  the tag pinned in their own `docker-compose.yml`, and nothing is shared.
  With [`docker-compose.build.yml`](#building-the-image-yourself), both tag
  the image `fireside:local` by default, so `docker compose up --build` in
  the second clone replaces the image your real instance uses. The running
  container keeps its old image, but the next time it is recreated
  (`docker compose up -d`, an upgrade, a changed setting), it starts the
  second clone's code. Give the test clone its own tag in its `.env`:

  ```sh
  # .env in the second clone
  COMPOSE_FILE=docker-compose.yml:docker-compose.build.yml
  FIRESIDE_LOCAL_IMAGE=fireside:test
  ```

And in the second clone's `.env`: another `FIRESIDE_PORT` (e.g. `3110`), its
own data folder (the default `./data` inside that clone is fine), and no
`COMPOSE_PROFILES=tunnel`, so only one `cloudflared` uses your tunnel token.

## Configuration

Settings come from `.env` in the repo folder (copy it from `.env.example`,
which has the same notes). Variables set in the environment take precedence
over `.env`. Every variable is optional, and an empty value means the
default.

If a value is invalid, the server lists every problem (never the values) and
exits with code 78. The systemd service doesn't restart then. The CLI and
`pnpm seed` exit with code 1. Relative paths are resolved from the repo
folder, however the server is started.

### Network

| Variable | Default     | Values     | Meaning                                                                                                                                                                                                             |
| -------- | ----------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HOST`   | `127.0.0.1` | an address | Interface the server listens on. **Keep `127.0.0.1`.** Docker ignores it (always `127.0.0.1`). Any other value makes it reachable from other machines. For access from outside, see [Remote access](#remote-access) |
| `PORT`   | `3100`      | 1–65535    | Port for the dashboard and the API. Docker ignores it: use `FIRESIDE_PORT`                                                                                                                                          |

### Tunnel

Leave these unset unless you follow [docs/tunnel.md](tunnel.md).

| Variable                     | Default                  | Values                                          | Meaning                                                                                                                                                                                                                                                                    |
| ---------------------------- | ------------------------ | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_URL`                 | unset                    | an origin, e.g. `https://dashboard.example.com` | The address the dashboard is reached at from outside (scheme and host only). In login mode it is the one host besides localhost the dashboard answers to, and invite and reset links use it. Must be `https` (`http` only for localhost), or the server refuses to start   |
| `TRUSTED_PROXY`              | unset                    | `cloudflare`                                    | Cloudflare Tunnel is in front. In login mode, requests from loopback with Cloudflare's headers are allowed for the `PUBLIC_URL` host, which is then only answered that way. The client IP for limits and logs comes from `CF-Connecting-IP`. Needs an `https` `PUBLIC_URL` |
| `COMPOSE_PROFILES`           | unset                    | `tunnel`                                        | Docker only, read by Compose: also start and update the `cloudflared` service                                                                                                                                                                                              |
| `FIRESIDE_TUNNEL_TOKEN_FILE` | `./secrets/tunnel-token` | a path                                          | Docker only, read by Compose: the file with the tunnel token, mode `0600`, owned by `FIRESIDE_UID`. `scripts/systemd/install.sh --tunnel` always reads `./secrets/tunnel-token`                                                                                            |

### Users

| Variable    | Default          | Values   | Meaning                                                                                                                                                    |
| ----------- | ---------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MAX_USERS` | unset (no limit) | 1–100000 | Most users this instance may have, deactivated ones included. Checked when an admin creates an invite and when it is used (not by `pnpm cli users create`) |

### Time and storage

| Variable   | Default  | Values                                 | Meaning                                                                                                                                                                                                                                                                                                                               |
| ---------- | -------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TZ`       | `UTC`    | an IANA name, e.g. `Europe/Oslo`       | Time zone for days and weeks (screen time, weekly summaries, backup times). Offsets like `+01:00` are refused. Timestamps are stored in UTC                                                                                                                                                                                           |
| `LOCALE`   | `en-GB`  | `en-GB`, `de-DE` or `nb-NO` (any case) | Default number format in the dashboard (`1,234,567.8`, `1.234.567,8`, `1 234 567,8`) for users who haven't chosen their own; each user can choose their own under Settings → Profile. Dates are not affected. An unsupported value gives a warning at startup and falls back to `en-GB`; unlike a bad `TZ`, it never stops the server |
| `DATA_DIR` | `./data` | a path                                 | Folder for the database (`fireside.db`), the lock file and the two-factor key. Docker ignores it and uses `/data`: use `FIRESIDE_DATA_PATH` for the host folder                                                                                                                                                                       |

### Backups

| Variable              | Default              | Values          | Meaning                                                                                                                                   |
| --------------------- | -------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `BACKUP_DIR`          | `<DATA_DIR>/backups` | a path          | Folder for backups. Docker uses `/data/backups` (`data/backups` on the host)                                                              |
| `BACKUP_ENABLED`      | `true`               | `true`, `false` | Automatic backups while the server runs. `pnpm cli backup` works either way                                                               |
| `BACKUP_TIME`         | `04:00`              | `HH:MM`         | Time of the daily backup, in `TZ`                                                                                                         |
| `BACKUP_KEEP_DAILY`   | `7`                  | 0–1000          | Keep the newest backup of each of the last N days. `0` turns the level off                                                                |
| `BACKUP_KEEP_WEEKLY`  | `4`                  | 0–1000          | The same for ISO weeks (Monday to Sunday)                                                                                                 |
| `BACKUP_KEEP_MONTHLY` | `6`                  | 0–1000          | The same for months. The longest level that is on is also the maximum age of every file (see [Backups and restore](#backups-and-restore)) |

### Logging

| Variable    | Default | Values                                                       | Meaning                  |
| ----------- | ------- | ------------------------------------------------------------ | ------------------------ |
| `LOG_LEVEL` | `info`  | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent` | How much the server logs |

### External sources

All off by default. Nothing is called until both the feature and
`USER_AGENT_CONTACT` are set. See
[Optional external sources](#optional-external-sources).

| Variable              | Default | Values                                | Meaning                                                                                                                                                      |
| --------------------- | ------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `USER_AGENT_CONTACT`  | unset   | an email address or URL, no spaces    | Contact for whoever runs this instance, sent as `Fireside/<version> (+<contact>)` in the User-Agent of every external call. Required for any external source |
| `PRICES_ENABLED`      | `false` | `true`, `false`                       | Fetch current Grand Exchange prices from the OSRS Wiki, about 24 calls a day ([details](#optional-external-sources))                                         |
| `RUNEPROFILE_ENABLED` | `false` | `true`, `false`                       | Fetch the collection log from RuneProfile for the accounts each owner turns it on for                                                                        |
| `RUNEPROFILE_API_KEY` | unset   | printable ASCII, up to 200 characters | Optional RuneProfile API key (ask in the RuneProfile Discord). Not needed. Keep it secret                                                                    |

### Discord bot

Off by default. Set up as in [docs/discord.md](discord.md).

| Variable                 | Default                   | Values                      | Meaning                                                                                                                        |
| ------------------------ | ------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `DISCORD_ENABLED`        | `false`                   | `true`, `false`             | Run your own Discord bot in one Discord server                                                                                 |
| `DISCORD_TOKEN_FILE`     | `./secrets/discord-token` | a path                      | File with the bot token, mode `600`. Relative to the repo root. Docker: set by `docker-compose.discord.yml`, ignored in `.env` |
| `DISCORD_GUILD_ID`       | unset                     | a Discord ID (17–20 digits) | The Discord server the bot answers in. Required when the bot is on                                                             |
| `DISCORD_APPLICATION_ID` | unset                     | a Discord ID (17–20 digits) | Optional: read from Discord with the token when unset                                                                          |

### Docker settings

Read by Docker Compose from `.env` or your shell, not by the server.

| Variable                      | Default                   | Values                                        | Meaning                                                                                                                                                                                                                                |
| ----------------------------- | ------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FIRESIDE_DATA_PATH`          | `./data`                  | a path                                        | Host folder with the database, mounted at `/data`. Relative to `docker-compose.yml`. An existing database is used as is                                                                                                                |
| `FIRESIDE_PORT`               | `3100`                    | 1–65535                                       | Port on `127.0.0.1` for the dashboard and the plugin. The only port variable Compose reads: in Docker, change this, not `PORT`                                                                                                         |
| `FIRESIDE_UID`                | `1000`                    | a user ID                                     | User the server and `cloudflared` run as. Must own `FIRESIDE_DATA_PATH` and the token file                                                                                                                                             |
| `FIRESIDE_GID`                | `1000`                    | a group ID                                    | Group the server and `cloudflared` run as                                                                                                                                                                                              |
| `COMPOSE_FILE`                | unset                     | `docker-compose.yml:docker-compose.build.yml` | Read by Compose: build the image from the checkout instead of pulling the release ([Building the image yourself](#building-the-image-yourself)). Add `:docker-compose.discord.yml` for the Discord bot ([docs/discord.md](discord.md)) |
| `FIRESIDE_LOCAL_IMAGE`        | `fireside:local`          | an image tag                                  | Tag for the image built with `docker-compose.build.yml`. Give a second clone its own ([A second instance in another clone](#a-second-instance-in-another-clone))                                                                       |
| `FIRESIDE_DISCORD_TOKEN_FILE` | `./secrets/discord-token` | a path                                        | Discord bot token file, mounted by `docker-compose.discord.yml` ([docs/discord.md](discord.md)). Mode `600`, owned by `FIRESIDE_UID`                                                                                                   |

## Local mode and login mode

Fireside starts in **local mode**: no login, and the dashboard only answers
on the machine it runs on. A request is refused with `403` unless it comes
from a loopback address (`127.0.0.1`, `::1`) with `Host` set to `localhost`,
`127.0.0.1` or `[::1]`, without any proxy header. Changes also need a
matching `Origin` if the browser sends one. You act as the admin.

As soon as any user has a password, the server is in **login mode**: the
dashboard asks for a username and password, also on that machine. It still
only answers on localhost, unless you set up [remote access](#remote-access).

```sh
pnpm cli users set-password admin     # turn login on (asks for the password)
pnpm cli users rename admin <name>    # pick your own username
pnpm cli users list
pnpm cli users clear-password <name>  # back to local mode (only with one user)
```

You can also set the first password under **Settings → Profile**. Passwords
are at least 12 characters. The CLI reads them from the terminal (or one per
line from stdin), never from arguments. With more than one user, the server
refuses to start unless at least one has a password.

The health check, the plugin's ingest (`/api/v1/ingest`, which needs an API
key) and the dashboard's static files are not behind this check. They hold no
data without a key.

**Sessions.** The login cookie is `Secure`. Chrome and Firefox keep it on
`http://localhost`; Safari may not, so use Chrome or Firefox there, or HTTPS.
A login lasts 30 days after you last used it, and at most 90 days in all.
A password change, a password reset and **Log out everywhere** end every
session.

**Login limits.** Failed logins are limited per IP (20, then a growing wait
up to 15 minutes) and per username (10). A browser you have fully logged in
from is remembered for a year and skips the per-username limit, so someone
guessing your password can't lock you out of a device you've used before. A
new browser (also a private window) can stay blocked as long as someone keeps
attacking your username: log in from a device you've used before, which also
clears the failures counted against your name. Limits are kept in memory and
forgotten an hour after the last failure, or on restart.

## Users and invites

Users only join by invite, in login mode. Every user's data is separate: a
user sees only their own OSRS accounts, and an admin sees other users'
names, API keys and linked Discord names, not their game data. There is no ranking or comparison
between users.

**Before you invite anyone**, write who runs the instance and how to reach
you under **Settings → Server → Instance text**. It is shown without login on
`/about`, linked from the login page and the footer. Until you change it, a
default text describes what this server stores and for how long, built from
your settings, with `[your name]` and `[how to reach you]` placeholders.

**Inviting someone** (admin): **Settings → Users → Create invite**.

- A label (who it is for, only shown to admins), the role (Member or Admin),
  how long the link works (1, 7 or 30 days) and **Can create API keys**. The
  default for that switch is under **Settings → Server → New invites**.
- Copy the link and send it however you like. It works once. The secret part
  is after the `#`, so it never reaches a server log.
- At most 20 invites can be active at a time, and `MAX_USERS` limits the
  number of users.
- The person opens the link in a browser, picks a username and password, and
  is logged in.
- With `PUBLIC_URL` set, links use it. Without it, they use the address you
  opened the dashboard at and only work on this machine.

**Managing users** (admin, Settings → Users): rename, change role, allow or
block creating API keys (optionally revoking their active keys), deactivate
(ends their sessions; their keys stop working), turn off 2FA, create a
**password reset link** (works for 24 hours; asks for a 2FA code too if they
have 2FA), and delete. The last active admin can't be demoted, deactivated or
deleted. Users can delete themselves under **Settings → Profile**. Deleting a
user removes all their data, including the raw events.

`pnpm cli users create <name> [--admin]` also creates a user (login mode
only) and asks for their password.

## API keys

The plugin authenticates with an API key. Keys start with `fs_`, are shown
once when created, and only a hash is stored.

- **Settings → API keys:** create your own key (in login mode only if you are
  allowed to), see when each one was last used, and revoke it.
- **Settings → Users** (admin): create a key for any user, and see and revoke
  everyone's keys. A key an admin revokes shows as "Revoked by admin" to its
  owner.
- **CLI:** `pnpm cli keys create <name> [--user <username>]`, `keys list`
  (every user's keys with owners) and `keys revoke <id>`. `--user` is needed
  when there are several users. The CLI isn't limited by the
  "Can create API keys" switch.

Each user can have at most 10 active keys. Make one key per computer, so you
can revoke one without touching the others.

A key only works for the plugin's endpoints under `/api/v1/ingest`: sending
events and icons, and checking the connection. It can't read your data or log
in to the dashboard. A revoked key, or the key of a deactivated user, gets `401`
at once, and the plugin then stops sending and says so. Requests without a
valid key are limited per IP.

## Two-factor authentication

Two-factor authentication (2FA) is optional for every user and strongly
recommended for admins: **Settings → Profile → Two-factor authentication**.
Scan the QR code with an authenticator app, enter its code, and save the ten
recovery codes. Each recovery code logs you in once if you lose your phone.
Turning 2FA on and making new recovery codes log out your other browsers.

A remembered browser never skips the 2FA step: it only skips the
per-username login limit. A password reset link keeps 2FA on and asks for a
code too.

If someone loses both their phone and their recovery codes, an admin turns
2FA off under **Settings → Users**, or you run:

```sh
pnpm cli users reset-2fa <name>
```

### The two-factor key, `fireside.key`

The first time someone turns on 2FA, the server makes `DATA_DIR/fireside.key`
(in Docker: `data/fireside.key` on the host, next to the database). It
encrypts the 2FA secrets in the database and is **never in a backup**, so a
copy of the database or a backup alone can't make login codes.

> [!IMPORTANT]
> Keep a copy of `fireside.key` separately from the backups (once is enough,
> e.g. in your password manager). When you restore or move to another
> machine, put it back in `DATA_DIR` with mode `0600`. Without it, users with
> 2FA can't log in and their recovery codes don't work, until you turn 2FA
> off for them with `pnpm cli users reset-2fa <name>`. The server logs a
> warning for each of them when it starts.

## Autostart

Pick **one** way to run the server: Docker or a systemd user service. Both
restart it after a crash and start it again after a reboot.

### Docker at boot

The container has `restart: unless-stopped`, so it comes back whenever the
Docker daemon starts. Enable that at boot:

```sh
sudo systemctl enable --now docker.service
```

`docker compose stop` or `down` keeps the container stopped after a reboot.
`docker compose up -d` brings it back.

### systemd

`./scripts/systemd/install.sh` (run after `pnpm build`) writes `~/.config/systemd/user/fireside.service` with absolute
paths (from `deploy/systemd/server.service.in`), then enables and starts it.
The service reads `.env`, runs `server/dist/index.js` with
`NODE_ENV=production`, restarts 5 seconds after a crash (not after a
configuration error or when another server holds the database), has
`UMask=0077`, and logs to the journal.

Options: `--print` shows the unit without installing it, `--no-enable` only
writes it, `--node <path>` uses a specific Node binary, and `--uninstall`
removes it. `--tunnel` does the same for the Cloudflare Tunnel service
([docs/tunnel.md](tunnel.md)).

```sh
systemctl --user status fireside
journalctl --user -u fireside -f
systemctl --user restart fireside
```

**Node from fnm.** fnm puts `node` on a temporary per-shell path that a
service can't see. So the unit doesn't store a Node path: each time it starts,
it asks fnm (`fnm exec --using=.node-version`) for the installed Node that
matches `.node-version`. A Node upgrade within that version is picked up on
the next restart, and it never runs a different major version than the one
`pnpm install` built the native modules for. If no matching version is
installed, the service stops with an error in the journal (run
`fnm install`). Without fnm, the script uses the `node` on your `PATH`.

**Start at boot, or at login.** A user service starts when you log in and
stops when you log out. To start it at boot and keep it running after you
log out, turn on lingering once:

```sh
loginctl enable-linger $USER    # undo: loginctl disable-linger $USER
```

**`pnpm dev` next to the service.** Both read the same `.env`, so give the
dev server its own folder and port. Variables set in the shell take
precedence over `.env`:

```sh
env DATA_DIR=./data-dev PORT=3101 pnpm dev
```

### One server per database

While a server runs, it holds a lock on `DATA_DIR/fireside.lock`. The
operating system releases it when the server stops, also after a crash, so
there is never a stale lock to remove. A second server on the same folder
(Docker, systemd or `pnpm dev`) exits with code 75 before it opens the
database, and says which server might be running.

`pnpm cli` (keys, users, rebuild, reprocess, backup) works while the server
runs. Without a server, the CLI holds the lock while it runs and applies
pending migrations. While a server runs, the CLI never migrates: if your
checkout expects a newer database version than the running server uses, it
refuses and asks you to stop the server first. `restore` and `pnpm seed` need
the folder to themselves.

## Backups and restore

While the server runs, it backs up the database every day at `BACKUP_TIME`
(default 04:00 in `TZ`), and when it starts if the newest backup is more than
24 hours old. Backups are safe while the plugin sends data (SQLite
`VACUUM INTO`, a consistent snapshot), and each one is checked with
`PRAGMA integrity_check`, and read back after compression, before it counts. **Settings → Server** shows the
last backup, how many are kept, and the last error if one failed.

Backups are gzipped and named `fireside-<YYYYMMDD>-<HHMMSS>Z.db.gz` (UTC) in
`BACKUP_DIR`, usually a quarter to a fifth of the database's size. Backups from
before compression (`fireside-<…>Z.db`) still count, age out the same way and
restore as before. While a backup is written it has a temporary name
(`.fireside-backup-….tmp`): a backup that is interrupted (a crash, a full disk)
never counts, and its temporary files are removed an hour later. When the
server stops during a backup, it waits up to 10 seconds for it to finish,
then stops it, and that backup doesn't count.

**Which ones are kept.** The newest backup of each of the last 7 days, 4 ISO
weeks and 6 months (`BACKUP_KEEP_*`), in `TZ`. The newest backup is always
kept. No file is kept longer than the longest level reaches (6 months by
default): not a backup taken by hand with `pnpm cli backup`, and not the
copies the server takes before a migration (`fireside-pre-migrate-….db`) or
a restore (`fireside-pre-restore-….db`). Other files in `BACKUP_DIR` are
never deleted.

Old files are removed after each backup and when the server starts. The age
counts only the time the server has run since the newest earlier backup, not
the wall clock, so a clock that jumps ahead can't wipe the folder. After the
server has been stopped for a while, old files go that much later. With every
`BACKUP_KEEP_*` at 0 only the newest backup is kept.

```sh
pnpm cli backup                                     # back up now (safe while the server runs)
pnpm cli restore data/backups/fireside-20261114-030000Z.db.gz
pnpm cli restore fireside-20261114-030000Z.db.gz    # a bare name is looked up in BACKUP_DIR
pnpm cli restore fireside-20261001-030000Z.db       # an older, uncompressed backup
```

A bare name without `.gz` finds the compressed backup too, so
`pnpm cli restore fireside-20261114-030000Z.db` also works.

**Opening a backup by hand.** A backup is an ordinary SQLite database in gzip.
Copy it out of `BACKUP_DIR`, unpack it with `-k` (keeps the `.gz`) and open
the copy read-only:

```sh
mkdir -p ~/fireside-inspect
cp data/backups/fireside-20261114-030000Z.db.gz ~/fireside-inspect/
gunzip -k ~/fireside-inspect/fireside-20261114-030000Z.db.gz
sqlite3 -readonly ~/fireside-inspect/fireside-20261114-030000Z.db
```

Don't unpack inside `BACKUP_DIR`: there the unpacked file has a backup's name,
and retention deletes it after the next backup (the `.gz` is kept). Settings →
Server doesn't count it as another backup. Delete the
copy when you are done; it holds everything the database does.

### Disk space

`DATA_DIR` and `BACKUP_DIR` are usually on the same disk (in Docker,
`data/backups` is inside `data`), so count them together.

- **During a backup**, the database is first copied uncompressed and then
  gzipped, and both exist for a moment: you need free space for about the
  size of the database plus its compressed copy (about 1.1–1.3 times the
  database). Afterwards only the compressed backup is left.
- **During a restore**, up to three database-sized files exist at once, next
  to the backup itself: the current database, the unpacked backup and the
  copy that becomes the new database; then the current database, that copy
  and the pre-restore copy of the current database. That is about three times
  the database's size in all, plus the compressed backup. All of it is
  written in `DATA_DIR` and `BACKUP_DIR`, never in `/tmp` (a RAM-backed tmpfs
  in Docker).

> [!TIP]
> On a small disk, check the free space before you restore (`df -h` on the
> folder that holds `DATA_DIR`). A restore that runs out of space changes
> nothing, but it is quicker to free space first, for example by moving old
> backups or `fireside-pre-*` copies elsewhere.

### Restore

Restore replaces the database with a backup:

1. Stop the server (Ctrl-C, `systemctl --user stop fireside`, or
   `docker compose stop`). Restore refuses while a server uses the same
   `DATA_DIR`.
2. Run `pnpm cli restore <file>`. In Docker:
   `docker compose run --rm fireside fireside restore <file>` (backups are
   in `/data/backups` in the container, so the file name is enough). It
   takes a compressed `.db.gz` backup or an older uncompressed `.db` one. It
   unpacks a compressed backup into `DATA_DIR` and checks it first and changes nothing if the file is damaged or
   comes from a newer Fireside version (upgrade first). A backup from an
   older version is migrated. The current database is kept as
   `fireside-pre-restore-<time>.db` in `BACKUP_DIR`, until it ages out like
   the other backups.
3. Start the server again.

If a restore is interrupted (Ctrl-C, a crash), nothing was changed unless it
said "Restored". Its temporary files in `DATA_DIR` (`.fireside.db.restore-…`)
are removed the next time the server starts or `pnpm cli` runs with the
server stopped.

If the restored database has users with 2FA, `fireside.key` must be in
`DATA_DIR` ([The two-factor key](#the-two-factor-key-firesidekey)).

### Copying backups elsewhere

> [!IMPORTANT]
> Backups on the same disk as the database do not protect against a disk
> failure. Copy `BACKUP_DIR` to another disk or machine as well.

- **Copy it regularly**, e.g. with a daily `rsync` or your normal backup
  tool. The backups and their folder are readable only by the user the
  server runs as (`0600` in a `0700` folder), so run the copy as that user.
  In Docker that is `FIRESIDE_UID`. Leave out the temporary files of a backup
  that is being written (`.fireside-backup-*`). The backups are already
  compressed, so compressing them again in transit (`rsync -z`) gains
  little. For example, as a daily user timer or cron job:

  ```sh
  rsync -a --delete --exclude '.fireside-backup-*' ~/fireside/data/backups/ /mnt/backup-disk/fireside/
  ```

- **Or put `BACKUP_DIR` on another disk.** Without Docker, set `BACKUP_DIR`
  in `.env`. In Docker, mount the disk at `/data/backups` in a
  `docker-compose.override.yml` (the folder must be writable by
  `FIRESIDE_UID`):

  ```yaml
  services:
    fireside:
      volumes:
        - /mnt/backup-disk/fireside:/data/backups
  ```

Keep `fireside.key` separately, not with the copied backups.

## Upgrading

Check the [changelog](../CHANGELOG.md) for what is new, and run the commands
from the `fireside` folder. The first one takes a backup.

**With Docker:**

```sh
docker compose exec fireside fireside backup
git pull                  # also brings the new image tag
docker compose pull
docker compose up -d
```

With the tunnel profile on, `docker compose pull` also fetches a new
`cloudflared` image ([docs/tunnel.md](tunnel.md#7-updating)). If you
[build the image yourself](#building-the-image-yourself), replace the last two
commands with `docker compose pull --ignore-buildable` (for `cloudflared`) and
`docker compose up -d --build`.

**Without Docker:**

```sh
pnpm cli backup
git pull
pnpm install
pnpm build
systemctl --user restart fireside
```

Run `install.sh` again only if you move the `fireside` folder. If
`.node-version` changed, install that Node.js version first.

**Check it:** **Settings → Server** shows the running version.

When a new version needs database changes, the server first copies the
database to `fireside-pre-migrate-<time>.db` in `BACKUP_DIR` (and stops if
that fails), then applies all pending migrations in one transaction. A
database from a newer Fireside version is refused ("Is the database from a
newer version?"): restore a backup from before the downgrade, or upgrade
again.

When a new version changes how existing data is derived (for example, how AFK
time is counted), the server recomputes it at the same startup, after the
migrations and in the same transaction. The copy before migrating is taken
first. There is no manual step. That start takes a little longer, and the log
says "Recomputed projections after a rule change" with the time it took. The
plugin retries anything it sends meanwhile.

### Upgrading to hourly prices

The version that bases prices on hourly volume-weighted averages
([ADR 0021](decisions/0021-prices-from-hourly-volume-weighted-averages.md))
drops the stored prices and the old Price movers history: they were single
fetches and cannot be compared with averages. With `PRICES_ENABLED` on, the
first start fetches the last 48 hours (about 8 minutes). Until then bank
values use the snapshot prices. Price movers shows 24 h after that first
catch-up, and 7 d and 30 d after 7 and 30 days, as on a new instance.

## Moving to another machine

1. **On the old machine, take a fresh backup** while the server runs:
   `pnpm cli backup` (Docker: `docker compose exec fireside fireside backup`).
2. **Stop the server** (and the tunnel, if you use one).
3. **Copy to the new machine:** that backup (`fireside-….db.gz`), `fireside.key` from `DATA_DIR`
   (if anyone uses 2FA), `.env` and, with the tunnel, `secrets/tunnel-token`.
   Keep them `0600` and owned by the user that runs Fireside there.
4. **On the new machine:** [install Fireside](#before-you-start), but don't
   start it yet. Put `fireside.key` in
   the data folder, and restore the backup ([Restore](#restore)). Then start
   the server.
5. **Plugins:** with a tunnel, the address stays the same and nobody changes
   anything ([docs/tunnel.md](tunnel.md#8-moving-to-another-machine)).
   Otherwise, change the plugin's server URL. Data sent in the meantime waits
   in the plugin's queue.

## Remote access

By default the dashboard and the plugin only work on the machine the server
runs on.

**The plugin needs https for a server on another machine.** From plugin
0.2.0 it sends nothing over plain `http` except to `localhost`, `127.0.0.1`
or `::1`, so a RuneLite on another computer must reach the server at an
`https://` address. Older plugins only warn. The way to get one is the
tunnel below.

**Cloudflare Tunnel** is the supported way to reach the dashboard from
outside: from your phone, or for friends whose plugins send data to your
server. `cloudflared` on the same machine connects out to Cloudflare, so no
ports are opened on your router and the server keeps listening on
`127.0.0.1`. You need a domain on Cloudflare (the free plan is enough), login
mode and 2FA for the admin. The dashboard is then on the public internet,
protected by the login, and Cloudflare can see the traffic. The full guide is
in [docs/tunnel.md](tunnel.md).

**Tailscale Serve is not supported yet.** `tailscale serve` forwards requests
with its own `Host` and `X-Forwarded-*` and `Tailscale-*` headers, which the
dashboard refuses (`403`). The plugin's ingest isn't behind that check, so a
plugin can send data through `tailscale serve`, but every request then comes
from `127.0.0.1` as far as the server knows, so the limit for requests
without a valid key is shared by all of them. From plugin 0.2.0 that only
works with `tailscale serve` over https (a `*.ts.net` address): the plugin
refuses `http://100.x.x.x` like any other plain http to another machine.
Don't set `HOST` to a Tailscale address either: that makes the server listen
beyond loopback, which the dashboard refuses anyway.

**A reverse proxy such as Caddy is not supported.** It needs open ports on
the machine or router, which
[ADR 0012](decisions/0012-remote-access-through-cloudflare-tunnel.md) rules
out, and the server trusts no proxy but the tunnel (`TRUSTED_PROXY` only
takes `cloudflare`), so client IPs in the limits and logs would be wrong.

## Installing on a phone

The dashboard can be installed as an app on your home screen. It opens
without the browser's address bar, with the Fireside icon. A phone only
offers this over HTTPS, so it works once the server is reachable through the
tunnel ([Remote access](#remote-access)). On a computer, Chrome also offers
it on `http://localhost`.

- **Android (Chrome):** open the dashboard, then menu (⋮) → _Install app_ (or
  _Add to home screen_ → _Install_).
- **iPhone and iPad (Safari):** open the dashboard, then Share → _Add to Home
  Screen_.

If you were invited, **create your account from the invite link first**, in
the phone's browser, and install the app afterwards. Invite and password
reset links always open in the browser, not in the installed app. The app
keeps nothing for offline use: there is no service worker, and the server
tells the browser never to store its data responses, so your data isn't left
on the phone after you log out.

## Optional external sources

Fireside works without internet access. Everything that calls out is off by
default, and nothing is called until **both** the feature and a contact are
set in `.env`:

```sh
USER_AGENT_CONTACT=you@example.com   # sent in the User-Agent of every call
PRICES_ENABLED=true
```

- **`PRICES_ENABLED`** fetches Grand Exchange trades from the
  [OSRS Wiki](https://oldschool.runescape.wiki/w/RuneScape:Real-time_Prices):
  one request per hour of trades, for all items, each hour once. Each item is
  then valued at the volume-weighted average of its last 24 hours of trades,
  so one odd trade does not move it. It fetches the missing hours when the
  bank, the net worth, Price movers or potion storage are opened, or while an
  account is logged in, and once a day otherwise, so Price movers have
  history: about 24 calls a day, up to 48 in one go after a pause (about 8
  minutes, 10 s apart). A page never waits for it: it shows the stored prices
  and their time. The bank and the net worth are then valued at current
  prices, which can differ slightly from RuneLite's own GE value. Bank
  history, loot and raid drops keep the prices from when they happened.
  Items without trades in the last 35 days keep the price the plugin
  recorded. If a fetch fails, the prices stored so far are kept.
- **`RUNEPROFILE_ENABLED`** fetches the collection log from
  [RuneProfile](https://runeprofile.com) for the accounts their owners turn
  it on for under **Settings → OSRS accounts**, by the account's current
  name. It needs the RuneProfile plugin in RuneLite, and **a RuneProfile
  profile is public**: anyone can see its collection log, quests and diaries.
  It syncs a couple of minutes after a session ends, every six hours and with
  **Sync now**, never more than once a minute per account. Turning it off for
  an account stops the lookups and keeps what was fetched.

**Settings → Server** shows each source, its last fetch and its last error.
What each call sends is in
[What data Fireside collects](data-collected.md#external-services).
