import type { DiscordLinkCodeResponse, DiscordLinkStatusResponse } from '@fireside/shared';
import type { FastifyPluginCallback } from 'fastify';
import { systemClock, type Clock } from '../auth/api-keys.js';
import { USER_ROUTE } from '../auth/dashboard-auth.js';
import { AlreadyLinkedError, createLinkCode, linkStatus, unlinkUser } from '../discord/links.js';
import { ApiError } from '../errors.js';
import { requestUser } from './account-scope.js';

export interface DiscordRoutesOptions {
  /** `DISCORD_ENABLED`: without the bot no link codes are made. */
  enabled: boolean;
  now?: Clock;
}

/**
 * Settings → Profile → Discord: a user's own link to a Discord user
 * (docs/discord.md). The bot uses the code in `/fireside link`.
 */
export const discordRoutes: FastifyPluginCallback<DiscordRoutesOptions> = (app, options, done) => {
  const now = options.now ?? systemClock;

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

  done();
};
