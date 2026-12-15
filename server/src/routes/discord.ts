import {
  accountParamsSchema,
  createDiscordRouteRequestSchema,
  discordRouteParamsSchema,
  updateDiscordPostsRequestSchema,
  updateDiscordRouteRequestSchema,
  updateDiscordSettingsRequestSchema,
  type AdminDiscordResponse,
  type DiscordChannelsResponse,
  type DiscordPostsResponse,
  type DiscordLinkCodeResponse,
  type DiscordLinkStatusResponse,
  type DiscordRolesResponse,
} from '@fireside/shared';
import type { FastifyPluginCallback, FastifyRequest } from 'fastify';
import { systemClock, type Clock } from '../auth/api-keys.js';
import { ADMIN_ROUTE, USER_ROUTE } from '../auth/dashboard-auth.js';
import type { DiscordBot } from '../discord/bot.js';
import { describeFailure } from '../discord/client.js';
import { getDiscordSettings, updateDiscordSettings } from '../discord/settings.js';
import { accountPosts, PostsOffError, setAccountPosts } from '../discord/posts/consent.js';
import {
  createRoute,
  deleteRoute,
  getRoute,
  listRoutes,
  outboxStatus,
  TooManyRoutesError,
  updateRoute,
} from '../discord/posts/routes.js';
import { emojiCount } from '../discord/posts/emojis.js';
import { weeklyStatus } from '../discord/posts/weekly.js';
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
      routes: listRoutes(app.db),
      outbox: outboxStatus(app.db),
      weekly: weeklyStatus(app.db),
      emojiCount: emojiCount(app.db),
    };
  };

  /** The server's text channels, or `409` when the bot can't read them. */
  const textChannels = async (request: FastifyRequest) => {
    let channels;
    try {
      channels = await options.bot?.()?.fetchTextChannels();
    } catch (error) {
      request.log.warn({ ...describeFailure(error) }, 'Discord channels could not be read');
      throw new ApiError(409, 'CONFLICT', "Discord didn't answer. Try again.");
    }
    if (!channels) throw new ApiError(409, 'CONFLICT', "The Discord bot isn't connected");
    return channels;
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

  // Which of your own accounts the bot may post about (consent per account).
  app.get('/auth/discord/posts', USER_ROUTE, (request): DiscordPostsResponse =>
    accountPosts(app.db, requestUser(request).id, options.enabled),
  );

  // Works with the bot off too: a user can always turn posts off.
  app.put('/auth/discord/posts/:accountId', USER_ROUTE, (request): DiscordPostsResponse => {
    const { accountId } = parseRequest(accountParamsSchema, request.params, 'params');
    const { enabled, weekly } = parseRequest(updateDiscordPostsRequestSchema, request.body, 'body');
    const user = requestUser(request);
    let done: boolean;
    try {
      done = app.db.transaction(
        (tx) =>
          setAccountPosts(tx, {
            userId: user.id,
            accountId,
            ...(enabled === undefined ? {} : { enabled }),
            ...(weekly === undefined ? {} : { weekly }),
            now: now(),
          }),
        { behavior: 'immediate' },
      );
    } catch (error) {
      if (error instanceof PostsOffError) throw new ApiError(409, 'CONFLICT', error.message);
      throw error;
    }
    if (!done) throw new ApiError(404, 'NOT_FOUND', 'Account not found');
    request.log.info({ userId: user.id, accountId, enabled, weekly }, 'Discord posts changed');
    return accountPosts(app.db, user.id, options.enabled);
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

  app.get(
    '/admin/discord/channels',
    ADMIN_ROUTE,
    async (request): Promise<DiscordChannelsResponse> => ({
      channels: await textChannels(request),
    }),
  );

  app.post('/admin/discord/routes', ADMIN_ROUTE, async (request): Promise<AdminDiscordResponse> => {
    const body = parseRequest(createDiscordRouteRequestSchema, request.body, 'body');
    // The channel must be one the bot sees now; its name is kept for the list.
    const channel = (await textChannels(request)).find(({ id }) => id === body.channelId);
    if (!channel) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid request', [
        { path: 'channelId', message: 'Not a text channel in the Discord server' },
      ]);
    }
    const actorUserId = requestUser(request).id;
    try {
      app.db.transaction(
        (tx) =>
          createRoute(
            tx,
            {
              channelId: channel.id,
              channelName: channel.name.slice(0, 100),
              type: body.type,
              minValue: body.type === 'valuable_drop' ? body.minValue : null,
              enabled: body.enabled ?? true,
            },
            { actorUserId, now: now() },
          ),
        { behavior: 'immediate' },
      );
    } catch (error) {
      if (error instanceof TooManyRoutesError) throw new ApiError(409, 'CONFLICT', error.message);
      throw error;
    }
    request.log.info({}, 'Discord route added');
    return adminView();
  });

  app.patch('/admin/discord/routes/:routeId', ADMIN_ROUTE, (request): AdminDiscordResponse => {
    const { routeId } = parseRequest(discordRouteParamsSchema, request.params, 'params');
    const body = parseRequest(updateDiscordRouteRequestSchema, request.body, 'body');
    if (Object.values(body).every((value) => value === undefined)) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid request', [
        { path: 'body', message: 'Change at least one setting' },
      ]);
    }
    const actorUserId = requestUser(request).id;
    const route = app.db.transaction(
      (tx) => {
        const current = getRoute(tx, routeId);
        // Only valuable drops have a minimum value.
        if (current && current.type !== 'valuable_drop' && body.minValue !== undefined) {
          throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid request', [
            { path: 'minValue', message: 'Only for valuable drops' },
          ]);
        }
        return updateRoute(tx, routeId, body, { actorUserId, now: now() });
      },
      { behavior: 'immediate' },
    );
    if (!route) throw new ApiError(404, 'NOT_FOUND', 'Route not found');
    request.log.info({ routeId }, 'Discord route changed');
    return adminView();
  });

  app.delete('/admin/discord/routes/:routeId', ADMIN_ROUTE, (request, reply) => {
    const { routeId } = parseRequest(discordRouteParamsSchema, request.params, 'params');
    const actorUserId = requestUser(request).id;
    const deleted = app.db.transaction(
      (tx) => deleteRoute(tx, routeId, { actorUserId, now: now() }),
      { behavior: 'immediate' },
    );
    if (!deleted) throw new ApiError(404, 'NOT_FOUND', 'Route not found');
    request.log.info({ routeId }, 'Discord route deleted');
    return reply.code(204).send();
  });

  app.post('/admin/discord/routes/:routeId/test', ADMIN_ROUTE, async (request, reply) => {
    const { routeId } = parseRequest(discordRouteParamsSchema, request.params, 'params');
    const route = getRoute(app.db, routeId);
    if (!route) throw new ApiError(404, 'NOT_FOUND', 'Route not found');
    let posted: boolean | undefined;
    try {
      posted = await options.bot?.()?.postTest(route.channelId, route.channelName);
    } catch (error) {
      const failure = describeFailure(error);
      request.log.warn({ ...failure }, 'Discord test message failed');
      throw new ApiError(
        409,
        'CONFLICT',
        failure.status === 403
          ? `The bot may not post in #${route.channelName}: give it View Channel, Send Messages, Embed Links and Attach Files there (${failure.message})`
          : `Discord refused the message: ${failure.message}`,
      );
    }
    if (posted !== true) throw new ApiError(409, 'CONFLICT', "The Discord bot isn't connected");
    return reply.code(204).send();
  });

  done();
};
