import {
  updateDiscordSettingsRequestSchema,
  type AdminDiscordResponse,
  type DiscordLinkCodeResponse,
  type DiscordLinkStatusResponse,
  type DiscordRolesResponse,
} from '@fireside/shared';
import type { FastifyPluginCallback } from 'fastify';
import { systemClock, type Clock } from '../auth/api-keys.js';
import { ADMIN_ROUTE, USER_ROUTE } from '../auth/dashboard-auth.js';
import type { DiscordBot } from '../discord/bot.js';
import { describeFailure } from '../discord/client.js';
import { getDiscordSettings, updateDiscordSettings } from '../discord/settings.js';
import { anyPasswordSet } from '../users/users.js';
import { jsonBodiesOnly } from './json-body.js';
import { parseRequest } from './parse.js';
import { AlreadyLinkedError, createLinkCode, linkStatus, unlinkUser } from '../discord/links.js';
import { ApiError } from '../errors.js';
import { requestUser } from './account-scope.js';

export interface DiscordRoutesOptions {
  /** `DISCORD_ENABLED`: without the bot no link codes are made. */
  enabled: boolean;
  /** `PUBLIC_URL`: `/fireside join` needs it for the link. */
  publicUrl: string | null;
  /** The running bot, once the server listens. Set by buildApp. */
  bot?: () => DiscordBot | undefined;
  now?: Clock;
}

/**
 * Settings → Profile → Discord: a user's own link to a Discord user
 * (docs/discord.md). The bot uses the code in `/fireside link`. Settings →
 * Discord (admin): the bot's state, who may use `/fireside join`, and the
 * server's roles to choose from.
 */
export const discordRoutes: FastifyPluginCallback<DiscordRoutesOptions> = (app, options, done) => {
  const now = options.now ?? systemClock;
  jsonBodiesOnly(app);

  const adminView = (): AdminDiscordResponse => {
    const status = options.bot?.()?.status();
    return {
      enabled: options.enabled,
      connection: options.enabled ? (status?.connection ?? 'starting') : 'off',
      lastError: status?.lastError ?? null,
      lastErrorAt: status?.lastErrorAt ?? null,
      joinAvailable: options.publicUrl !== null && anyPasswordSet(app.db),
      settings: getDiscordSettings(app.db),
    };
  };

  app.get('/auth/discord', USER_ROUTE, (request): DiscordLinkStatusResponse => {
    const status = linkStatus(app.db, requestUser(request).id, now);
    return { enabled: options.enabled, ...status };
  });

  app.post('/auth/discord/link-code', USER_ROUTE, (request): DiscordLinkCodeResponse => {
    if (!options.enabled) throw new ApiError(409, 'CONFLICT', 'The Discord bot is off');
    const user = requestUser(request);
    try {
      const code = createLinkCode(app.db, user.id, now);
      // The code itself is never logged.
      request.log.info({ userId: user.id }, 'Discord link code made');
      return code;
    } catch (error) {
      if (error instanceof AlreadyLinkedError) {
        throw new ApiError(409, 'CONFLICT', 'Already linked to a Discord account');
      }
      throw error;
    }
  });

  // Works with the bot off too: a user can always remove the link.
  app.delete('/auth/discord/link', USER_ROUTE, (request, reply) => {
    const user = requestUser(request);
    if (unlinkUser(app.db, user.id, now)) {
      request.log.info({ userId: user.id }, 'Discord account unlinked');
    }
    return reply.code(204).send();
  });

  // --- Admin: Settings → Discord ------------------------------------------

  app.get('/admin/discord', ADMIN_ROUTE, adminView);

  app.patch('/admin/discord', ADMIN_ROUTE, (request): AdminDiscordResponse => {
    const body = parseRequest(updateDiscordSettingsRequestSchema, request.body, 'body');
    if (Object.values(body).every((value) => value === undefined)) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid request', [
        { path: 'body', message: 'Change at least one setting' },
      ]);
    }
    const actorUserId = requestUser(request).id;
    app.db.transaction((tx) => updateDiscordSettings(tx, body, { actorUserId, now: now() }), {
      behavior: 'immediate',
    });
    request.log.info({ settings: Object.keys(body) }, 'Discord settings changed');
    return adminView();
  });

  app.get('/admin/discord/roles', ADMIN_ROUTE, async (request): Promise<DiscordRolesResponse> => {
    const bot = options.bot?.();
    let server;
    try {
      server = await bot?.fetchServer();
    } catch (error) {
      request.log.warn({ ...describeFailure(error) }, 'Discord roles could not be read');
      throw new ApiError(409, 'CONFLICT', "Discord didn't answer. Try again.");
    }
    if (!server) throw new ApiError(409, 'CONFLICT', "The Discord bot isn't connected");
    return {
      serverName: server.name,
      // Highest first, as in Discord. `@everyone` has the server's own ID,
      // and a bot's role can't be given to anyone.
      roles: server.roles
        .filter((role) => !role.managed && role.name !== '@everyone')
        .sort((a, b) => b.position - a.position)
        .map(({ id, name }) => ({ id, name })),
    };
  });

  done();
};
