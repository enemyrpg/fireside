import type {
  AdminDiscordResponse,
  CreateDiscordRouteRequest,
  DiscordChannelsResponse,
  DiscordPostsResponse,
  DiscordRolesResponse,
  UpdateDiscordRouteRequest,
  UpdateDiscordSettingsRequest,
  UpdateDiscordPostsRequest,
} from '@fireside/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiSend } from './client';

// Settings → Discord (admin): the bot's state, who may use `/fireside join`,
// the Discord server's roles, and where the bot posts. Settings → Profile:
// which of your own accounts it may post about (docs/discord.md).

export const ADMIN_DISCORD_KEY = ['admin', 'discord'] as const;
export const DISCORD_ROLES_KEY = ['admin', 'discord', 'roles'] as const;
export const DISCORD_CHANNELS_KEY = ['admin', 'discord', 'channels'] as const;
export const DISCORD_POSTS_KEY = ['auth', 'discord', 'posts'] as const;

/** `GET /admin/discord`. */
export function useAdminDiscord() {
  return useQuery({
    queryKey: ADMIN_DISCORD_KEY,
    queryFn: ({ signal }) =>
      apiGet<AdminDiscordResponse>('admin-discord-response', '/admin/discord', { signal }),
  });
}

/** `GET /admin/discord/roles`: only asked while the bot is connected. */
export function useDiscordRoles(connected: boolean) {
  return useQuery({
    queryKey: DISCORD_ROLES_KEY,
    queryFn: ({ signal }) =>
      apiGet<DiscordRolesResponse>('discord-roles-response', '/admin/discord/roles', { signal }),
    enabled: connected,
    // A `409` (Discord didn't answer) is shown with a retry button.
    retry: false,
  });
}

/** `PATCH /admin/discord`. */
export function useUpdateDiscordSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateDiscordSettingsRequest) =>
      apiSend<AdminDiscordResponse>('PATCH', '/admin/discord', {
        body,
        schema: 'admin-discord-response',
      }),
    onSuccess: (state) => {
      queryClient.setQueryData(ADMIN_DISCORD_KEY, state);
    },
  });
}

/** `GET /admin/discord/channels`: only asked while the bot is connected. */
export function useDiscordChannels(connected: boolean) {
  return useQuery({
    queryKey: DISCORD_CHANNELS_KEY,
    queryFn: ({ signal }) =>
      apiGet<DiscordChannelsResponse>('discord-channels-response', '/admin/discord/channels', {
        signal,
      }),
    enabled: connected,
    // A `409` (Discord didn't answer) is shown with a retry button.
    retry: false,
  });
}

/** `POST /admin/discord/routes`. */
export function useCreateDiscordRoute() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateDiscordRouteRequest) =>
      apiSend<AdminDiscordResponse>('POST', '/admin/discord/routes', {
        body,
        schema: 'admin-discord-response',
      }),
    onSuccess: (state) => {
      queryClient.setQueryData(ADMIN_DISCORD_KEY, state);
    },
  });
}

/** `PATCH /admin/discord/routes/:routeId`. */
export function useUpdateDiscordRoute() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ routeId, ...body }: UpdateDiscordRouteRequest & { routeId: number }) =>
      apiSend<AdminDiscordResponse>('PATCH', `/admin/discord/routes/${String(routeId)}`, {
        body,
        schema: 'admin-discord-response',
      }),
    onSuccess: (state) => {
      queryClient.setQueryData(ADMIN_DISCORD_KEY, state);
    },
  });
}

/** `DELETE /admin/discord/routes/:routeId`. */
export function useDeleteDiscordRoute() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (routeId: number) => apiSend('DELETE', `/admin/discord/routes/${String(routeId)}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ADMIN_DISCORD_KEY }),
  });
}

/** `POST /admin/discord/routes/:routeId/test`. */
export function useTestDiscordRoute() {
  return useMutation({
    mutationFn: (routeId: number) =>
      apiSend('POST', `/admin/discord/routes/${String(routeId)}/test`),
  });
}

/** `GET /auth/discord/posts`: which of your own accounts the bot may post about. */
export function useDiscordPosts(enabled: boolean) {
  return useQuery({
    queryKey: DISCORD_POSTS_KEY,
    queryFn: ({ signal }) =>
      apiGet<DiscordPostsResponse>('discord-posts-response', '/auth/discord/posts', { signal }),
    enabled,
  });
}

/** `PUT /auth/discord/posts/:accountId`. */
export function useSetDiscordPosts() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, ...body }: { accountId: number } & UpdateDiscordPostsRequest) =>
      apiSend<DiscordPostsResponse>('PUT', `/auth/discord/posts/${String(accountId)}`, {
        body,
        schema: 'discord-posts-response',
      }),
    onSuccess: (posts) => {
      queryClient.setQueryData(DISCORD_POSTS_KEY, posts);
    },
  });
}
