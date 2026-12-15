import type {
  AdminDiscordResponse,
  DiscordRolesResponse,
  UpdateDiscordSettingsRequest,
} from '@fireside/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiSend } from './client';

// Settings → Discord (admin): the bot's state, who may use `/fireside join`,
// and the Discord server's roles (docs/discord.md).

export const ADMIN_DISCORD_KEY = ['admin', 'discord'] as const;
export const DISCORD_ROLES_KEY = ['admin', 'discord', 'roles'] as const;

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
