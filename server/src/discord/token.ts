import { readFileSync, statSync } from 'node:fs';

// The Discord bot token is read from DISCORD_TOKEN_FILE when the bot starts,
// never from `.env` or the environment (which `docker inspect` and `/proc`
// show), and it never goes into the config or a log. Like an SSH key, a file
// that others can read is refused: the token gives full control of the bot.
// See docs/discord.md and docs/decisions/0023-discord-bot-through-one-gateway-module.md.

export type TokenResult = { ok: true; token: string } | { ok: false; problem: string };

/** Windows has no such modes: the check is skipped there. */
const HAS_MODES = process.platform !== 'win32';

// Discord tokens are three base64url parts joined by dots. Checked loosely, so
// a future format still works, but whitespace or a pasted command is caught.
const TOKEN_PATTERN = /^[A-Za-z0-9._-]{20,200}$/;

/**
 * The token from `path`, or why it can't be used. The problem never contains
 * the file's content.
 */
export function readTokenFile(path: string, hasModes: boolean = HAS_MODES): TokenResult {
  let mode: number;
  try {
    const stats = statSync(path);
    if (!stats.isFile()) return { ok: false, problem: `${path} is not a file` };
    mode = stats.mode;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === 'ENOENT') return { ok: false, problem: `${path} does not exist` };
    if (code === 'EACCES') return { ok: false, problem: `${path} can't be read by this user` };
    return { ok: false, problem: `${path} can't be read` };
  }
  if (hasModes && (mode & 0o077) !== 0) {
    return {
      ok: false,
      problem: `${path} can be read by other users (mode ${(mode & 0o777).toString(8)}); run chmod 600 on it`,
    };
  }
  let content: string;
  try {
    content = readFileSync(path, 'utf8');
  } catch {
    return { ok: false, problem: `${path} can't be read by this user` };
  }
  const token = content.trim();
  if (token === '') return { ok: false, problem: `${path} is empty` };
  if (!TOKEN_PATTERN.test(token)) {
    return { ok: false, problem: `${path} doesn't hold a bot token on its own` };
  }
  return { ok: true, token };
}
