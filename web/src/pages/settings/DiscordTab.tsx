import {
  BRANDING,
  MAX_DISCORD_JOIN_DAYS,
  type AdminDiscordResponse,
  type DiscordConnection,
  type DiscordJoinMode,
} from '@fireside/shared';
import type { ReactNode } from 'react';
import { useAdminDiscord, useDiscordRoles, useUpdateDiscordSettings } from '@/api/discord';
import { formErrorMessage } from '@/api/users';
import { Card, CardHeader } from '@/components/Card';
import { OptionCards } from '@/components/OptionCards';
import { SegmentedFilter } from '@/components/Segmented';
import { Switch } from '@/components/Switch';
import { CardSkeleton, ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { useFormat } from '@/hooks/useFormat';
import { SettingsLayout } from './SettingsLayout';

// Settings → Discord (admin): the bot's state and who may make a user with
// `/fireside join` (docs/discord.md). Each change is saved at once.

const COMMAND_ROOT = `/${BRANDING.shortName}`;
const COMMAND = `${COMMAND_ROOT} join`;
const KEY_COMMAND = `${COMMAND_ROOT} api-key`;

const CONNECTION: Record<DiscordConnection, string> = {
  off: 'Off',
  starting: 'Connecting',
  connected: 'Connected',
  failed: 'Not connected',
};

const dayOption = (days: number) => ({
  value: String(days),
  label: days === 1 ? '1 day' : `${String(days)} days`,
});

/** 1, 3 and 7 days, plus the stored value if the API set another one. */
function dayOptions(stored: number) {
  const days = [1, 3, MAX_DISCORD_JOIN_DAYS];
  if (!days.includes(stored)) days.push(stored);
  return days.sort((a, b) => a - b).map(dayOption);
}

function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-3 border-b border-border py-2.5 last:border-b-0">
      <div className="min-w-0 flex-1 text-text-3">{label}</div>
      {children}
    </div>
  );
}

function BotCard({ state }: { state: AdminDiscordResponse }) {
  const format = useFormat();
  return (
    <Card>
      <CardHeader title="Bot" />
      {state.enabled ? (
        <>
          <Row label="Status">
            <span>{CONNECTION[state.connection]}</span>
          </Row>
          {state.lastError !== null && (
            <Row label="Last problem">
              <span className="text-right">
                {state.lastError}
                {state.lastErrorAt !== null && (
                  <span className="block text-xs text-text-3">
                    {format.dateTime(state.lastErrorAt)}
                  </span>
                )}
              </span>
            </Row>
          )}
        </>
      ) : (
        <p className="m-0 text-sm text-text-2">
          The Discord bot is off. Turn it on with DISCORD_ENABLED and DISCORD_GUILD_ID, as in
          docs/discord.md. These settings are kept for when it is on.
        </p>
      )}
    </Card>
  );
}

function RoleList({
  connected,
  chosen,
  disabled,
  onChange,
}: {
  connected: boolean;
  chosen: readonly string[];
  disabled: boolean;
  onChange: (roleIds: string[]) => void;
}) {
  const roles = useDiscordRoles(connected);
  if (!connected) {
    return (
      <p className="m-0 text-sm text-text-2">
        The roles are read from Discord: they show up here once the bot is connected.
        {chosen.length > 0 &&
          ` ${String(chosen.length)} role${chosen.length === 1 ? ' is' : 's are'} chosen.`}
      </p>
    );
  }
  if (roles.isError) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-text-2">
        {formErrorMessage(roles.error, "Couldn't read the roles from Discord.")}
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            void roles.refetch();
          }}
        >
          Retry
        </Button>
      </div>
    );
  }
  if (!roles.data) return <CardSkeleton lines={2} />;
  const known = new Set(roles.data.roles.map((role) => role.id));
  const gone = chosen.filter((id) => !known.has(id));
  const toggle = (id: string, on: boolean) => {
    onChange(on ? [...chosen, id] : chosen.filter((other) => other !== id));
  };
  return (
    <div className="flex flex-col gap-2">
      {roles.data.roles.length === 0 && (
        <p className="m-0 text-sm text-text-2">
          {roles.data.serverName} has no roles to choose from. Make one in Discord first.
        </p>
      )}
      {roles.data.roles.map((role) => (
        <Switch
          key={role.id}
          label={role.name}
          checked={chosen.includes(role.id)}
          disabled={disabled}
          onChange={(on) => {
            toggle(role.id, on);
          }}
        />
      ))}
      {gone.map((id) => (
        <Switch
          key={id}
          label="A role that no longer exists"
          checked
          disabled={disabled}
          onChange={() => {
            toggle(id, false);
          }}
        />
      ))}
    </div>
  );
}

function JoinCard({ state }: { state: AdminDiscordResponse }) {
  const update = useUpdateDiscordSettings();
  const { settings } = state;
  const saving = update.isPending;
  const error = formErrorMessage(update.error, "Couldn't save the setting. Try again.");
  return (
    <Card>
      <CardHeader title={`Who can use ${COMMAND}`} />
      <div className="flex flex-col gap-4">
        <p className="m-0 text-sm text-text-2">
          {COMMAND} gives the person who asks an invite link only they can see, for a new member
          user linked to their Discord account. MAX_USERS and the limit on open invites still apply.
        </p>
        {!state.joinAvailable && (
          <p className="m-0 text-sm font-medium text-text">
            Needs login mode and PUBLIC_URL. Until then the bot answers that joining isn&apos;t
            turned on.
          </p>
        )}
        <OptionCards<DiscordJoinMode>
          label={`Who can use ${COMMAND}`}
          value={settings.joinMode}
          onChange={(joinMode) => {
            if (saving) return false;
            update.mutate({ joinMode });
            return undefined;
          }}
          options={[
            {
              id: 'roles',
              label: 'Only these roles',
              note: 'Members with one of the roles below',
            },
            {
              id: 'everyone',
              label: 'Everyone in the server',
              note: 'Anyone in the Discord server',
            },
          ]}
        />
        {settings.joinMode === 'everyone' ? (
          <p role="note" className="m-0 text-sm font-medium text-text">
            Anyone who can join your Discord server can make a user on this {BRANDING.displayName}{' '}
            server. Only use this in a server where you know everyone.
          </p>
        ) : (
          <>
            {settings.joinRoleIds.length === 0 && (
              <p className="m-0 text-sm text-text-2">No role is chosen, so nobody can join yet.</p>
            )}
            <RoleList
              connected={state.connection === 'connected'}
              chosen={settings.joinRoleIds}
              disabled={saving}
              onChange={(joinRoleIds) => {
                update.mutate({ joinRoleIds });
              }}
            />
          </>
        )}
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-text-2">Link works for</span>
          <SegmentedFilter
            label="Link works for"
            options={dayOptions(settings.joinDays)}
            value={String(settings.joinDays)}
            onChange={(value) => {
              update.mutate({ joinDays: Number(value) });
            }}
          />
        </div>
        <Switch
          label="New users can create API keys"
          checked={settings.joinCanCreateApiKeys}
          disabled={saving}
          onChange={(joinCanCreateApiKeys) => {
            update.mutate({ joinCanCreateApiKeys });
          }}
        />
        {error !== undefined && (
          <p role="alert" className="m-0 text-sm text-down">
            {error}
          </p>
        )}
      </div>
    </Card>
  );
}

function ApiKeyCard({ state }: { state: AdminDiscordResponse }) {
  const update = useUpdateDiscordSettings();
  const error = formErrorMessage(update.error, "Couldn't save the setting. Try again.");
  return (
    <Card>
      <CardHeader title={KEY_COMMAND} />
      <div className="flex flex-col gap-4">
        <p className="m-0 text-sm text-text-2">
          Lets linked users create an API key for the RuneLite plugin from Discord, if their user
          may create keys. The key is shown once, only to them, but it passes through Discord.
        </p>
        <Switch
          label={`Let users create API keys with ${KEY_COMMAND}`}
          checked={state.settings.apiKeyCommand}
          disabled={update.isPending}
          onChange={(apiKeyCommand) => {
            update.mutate({ apiKeyCommand });
          }}
        />
        {error !== undefined && (
          <p role="alert" className="m-0 text-sm text-down">
            {error}
          </p>
        )}
      </div>
    </Card>
  );
}

export function DiscordTab() {
  const state = useAdminDiscord();
  let body;
  if (state.isError) {
    body = (
      <ErrorState
        onRetry={() => {
          void state.refetch();
        }}
      />
    );
  } else if (!state.data) {
    body = <CardSkeleton lines={3} />;
  } else {
    body = (
      <>
        <BotCard state={state.data} />
        <JoinCard state={state.data} />
        <ApiKeyCard state={state.data} />
      </>
    );
  }
  return <SettingsLayout section="discord">{body}</SettingsLayout>;
}
