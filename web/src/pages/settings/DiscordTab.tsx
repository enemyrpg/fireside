import {
  BRANDING,
  DISCORD_EMOJI_LIMIT,
  DISCORD_OLD_DROP_HOURS,
  DISCORD_ROUTE_DETAILS,
  DISCORD_ROUTE_LABELS,
  DISCORD_ROUTE_TYPES,
  DISCORD_WEEKLY_POST_HOUR,
  MAX_DISCORD_JOIN_DAYS,
  MAX_DISCORD_ROUTE_VALUE,
  MAX_DISCORD_ROUTES,
  type AdminDiscordResponse,
  type CreateDiscordRouteRequest,
  type DiscordConnection,
  type DiscordJoinMode,
  type DiscordPostNames,
  type DiscordRoute,
  type DiscordRouteType,
  type DiscordWeeklyStatus,
} from '@fireside/shared';
import { useId, useState, type ReactNode, type SyntheticEvent } from 'react';
import {
  useAdminDiscord,
  useCreateDiscordRoute,
  useDeleteDiscordRoute,
  useDiscordChannels,
  useDiscordRoles,
  useTestDiscordRoute,
  useUpdateDiscordRoute,
  useUpdateDiscordSettings,
} from '@/api/discord';
import { fieldErrors } from '@/api/errors';
import { formErrorMessage } from '@/api/users';
import { Card, CardHeader } from '@/components/Card';
import { OptionCards } from '@/components/OptionCards';
import { SegmentedFilter } from '@/components/Segmented';
import { Switch } from '@/components/Switch';
import { CardSkeleton, ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { formatInt } from '@/format';
import { useFormat } from '@/hooks/useFormat';
import { parseGp } from '@/lib/gp-input';
import { routeText } from './discordRoutes';
import { SettingsLayout } from './SettingsLayout';

// Settings → Discord (admin): the bot's state, who may make a user with
// `/fireside join`, and where the bot posts drops and milestones (docs/discord.md).
// Each change is saved at once.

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

function RouteRow({ route }: { route: DiscordRoute }) {
  const update = useUpdateDiscordRoute();
  const remove = useDeleteDiscordRoute();
  const test = useTestDiscordRoute();
  const busy = update.isPending || remove.isPending;
  const error = update.isError
    ? formErrorMessage(update.error, "Couldn't save the route. Try again.")
    : remove.isError
      ? formErrorMessage(remove.error, "Couldn't delete the route. Try again.")
      : test.isError
        ? formErrorMessage(test.error, "Couldn't post the test message.")
        : undefined;
  return (
    <li className="flex flex-col gap-2 border-b border-border py-3 last:border-b-0">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <span className="font-medium">#{route.channelName}</span>
          <span className="block text-xs text-text-2">{routeText(route)}</span>
        </div>
        <Switch
          label={`Post in #${route.channelName}`}
          checked={route.enabled}
          disabled={busy}
          onChange={(enabled) => {
            update.mutate({ routeId: route.id, enabled });
          }}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={test.isPending}
          onClick={() => {
            test.mutate(route.id);
          }}
        >
          {test.isPending ? 'Posting…' : 'Send test message'}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => {
            remove.mutate(route.id);
          }}
        >
          Delete
        </Button>
      </div>
      {test.isSuccess && (
        <p role="status" className="m-0 text-xs text-text-2">
          Posted. Check #{route.channelName} in Discord.
        </p>
      )}
      {error !== undefined && (
        <p role="alert" className="m-0 text-xs text-down">
          {error}
        </p>
      )}
    </li>
  );
}

function AddRouteForm({ connected }: { connected: boolean }) {
  const channels = useDiscordChannels(connected);
  const create = useCreateDiscordRoute();
  const [channelId, setChannelId] = useState('');
  const [type, setType] = useState<DiscordRouteType>('valuable_drop');
  const [minValue, setMinValue] = useState('1M');
  const [invalid, setInvalid] = useState(false);
  const valueId = useId();
  if (!connected) {
    return (
      <p className="m-0 text-sm text-text-2">
        The channels are read from Discord: add a route once the bot is connected.
      </p>
    );
  }
  if (channels.isError) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-text-2">
        {formErrorMessage(channels.error, "Couldn't read the channels from Discord.")}
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            void channels.refetch();
          }}
        >
          Retry
        </Button>
      </div>
    );
  }
  if (!channels.data) return <CardSkeleton lines={1} />;
  const errors = fieldErrors(create.error);
  const message = invalid
    ? 'Type an amount like 1M, 500K or 2500000.'
    : create.isError
      ? (errors.channelId ?? formErrorMessage(create.error, "Couldn't add the route. Try again."))
      : undefined;
  const submit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    // Only valuable drops have a minimum value.
    const value = parseGp(minValue, MAX_DISCORD_ROUTE_VALUE);
    const request: CreateDiscordRouteRequest | undefined =
      type !== 'valuable_drop'
        ? { channelId, type }
        : value === undefined
          ? undefined
          : { channelId, type, minValue: value };
    setInvalid(request === undefined);
    if (request === undefined || channelId === '' || create.isPending) return;
    create.mutate(request, {
      onSuccess: () => {
        setChannelId('');
      },
    });
  };
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-2.5">
      <span className="text-xs text-text-2">Add a route</span>
      <div className="flex flex-wrap gap-2.5">
        <Select value={channelId} onValueChange={setChannelId}>
          <SelectTrigger aria-label="Channel" className="min-w-40 flex-1">
            <SelectValue placeholder="Choose a channel" />
          </SelectTrigger>
          <SelectContent>
            {channels.data.channels.map((channel) => (
              <SelectItem key={channel.id} value={channel.id} textValue={channel.name}>
                #{channel.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={type}
          onValueChange={(value) => {
            setType(value as DiscordRouteType);
            setInvalid(false);
          }}
        >
          <SelectTrigger aria-label="What to post" className="min-w-40 flex-1">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {DISCORD_ROUTE_TYPES.map((option) => (
              <SelectItem key={option} value={option} textValue={DISCORD_ROUTE_LABELS[option]}>
                {DISCORD_ROUTE_LABELS[option]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {type === 'valuable_drop' && (
          <div className="flex items-center gap-2">
            <Label htmlFor={valueId} className="text-xs font-normal whitespace-nowrap text-text-2">
              Item worth at least
            </Label>
            <Input
              id={valueId}
              value={minValue}
              autoComplete="off"
              className="w-28 bg-page"
              aria-invalid={invalid}
              onChange={(event) => {
                setMinValue(event.target.value);
                setInvalid(false);
              }}
            />
          </div>
        )}
        <Button type="submit" disabled={channelId === '' || create.isPending}>
          {create.isPending ? 'Adding…' : 'Add route'}
        </Button>
      </div>
      {type !== 'valuable_drop' && (
        <p className="m-0 text-xs text-text-2">Posts {DISCORD_ROUTE_DETAILS[type]}.</p>
      )}
      {channels.data.channels.length === 0 && (
        <p className="m-0 text-xs text-text-2">The Discord server has no text channels.</p>
      )}
      {message !== undefined && (
        <p role="alert" className="m-0 text-xs text-down">
          {message}
        </p>
      )}
    </form>
  );
}

const STATUS_TEXT: Record<DiscordWeeklyStatus['status'], string> = {
  waiting: 'waiting to be posted',
  sent: 'posted',
  failed: 'failed',
  expired: 'not posted: the bot was offline until Wednesday noon, or the route was turned off',
  skipped: 'not posted: too few players',
};

/** Week number of `2026-W50`. */
const weekNumber = (week: string) => String(Number(week.slice(6)));

/** Choices for the players a shared summary needs: 2–10, and a higher stored value. */
function playerOptions(current: number): number[] {
  const options = Array.from({ length: 9 }, (_, index) => index + 2);
  return options.includes(current) ? options : [...options, current];
}

/** The shared weekly summary: how many players it needs, and how the last one went. */
function WeeklySection({ state }: { state: AdminDiscordResponse }) {
  const update = useUpdateDiscordSettings();
  const { weekly, settings } = state;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm">Players needed for the shared weekly summary</span>
        <Select
          value={String(settings.weeklyMinPlayers)}
          onValueChange={(value) => {
            update.mutate({ weeklyMinPlayers: Number(value) });
          }}
        >
          <SelectTrigger aria-label="Players needed" className="w-20">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {playerOptions(settings.weeklyMinPlayers).map((option) => (
              <SelectItem key={option} value={String(option)}>
                {option}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <p className="m-0 text-xs text-text-3">
        Posted on Mondays at {String(DISCORD_WEEKLY_POST_HOUR)}:00 for last week, counting users
        (not accounts) with posts on who played. With fewer, nothing is posted: a total of one or
        two players says too much about each of them.
      </p>
      {weekly !== null && (
        <Row label="Last weekly summary">
          <span className="text-right">
            Week {weekNumber(weekly.week)}: {STATUS_TEXT[weekly.status]} ({weekly.players}{' '}
            {weekly.players === 1 ? 'player' : 'players'}, at least {weekly.minPlayers} needed)
          </span>
        </Row>
      )}
    </div>
  );
}

function PostsCard({ state }: { state: AdminDiscordResponse }) {
  const format = useFormat();
  const update = useUpdateDiscordSettings();
  const { settings, routes, outbox } = state;
  const error = formErrorMessage(update.error, "Couldn't save the setting. Try again.");
  return (
    <Card>
      <CardHeader title="Posts" />
      <div className="flex flex-col gap-4">
        <p className="m-0 text-sm text-text-2">
          The bot posts drops and milestones in the channels below, each route one kind, for the
          OSRS accounts whose users turned posts on in Settings → Profile. Nothing about an account
          is posted until they do. Give the bot View Channel, Send Messages, Embed Links and Attach
          Files in each channel.
        </p>
        {routes.length > 0 ? (
          <ul aria-label="Routes" className="m-0 list-none p-0">
            {routes.map((route) => (
              <RouteRow key={route.id} route={route} />
            ))}
          </ul>
        ) : (
          <p className="m-0 text-sm font-medium text-text">No routes yet, so nothing is posted.</p>
        )}
        {routes.length < MAX_DISCORD_ROUTES && (
          <AddRouteForm connected={state.connection === 'connected'} />
        )}
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-text-2">Name in posts</span>
          <OptionCards<DiscordPostNames>
            label="Name in posts"
            value={settings.postNames}
            onChange={(postNames) => {
              if (update.isPending) return false;
              update.mutate({ postNames });
              return undefined;
            }}
            options={[
              { id: 'osrs', label: 'OSRS name', note: 'The account’s name in the game' },
              {
                id: 'discord',
                label: 'Discord user',
                note: 'A mention that never pings; the OSRS name without a link',
              },
              { id: 'both', label: 'Both', note: 'The OSRS name and the Discord user' },
            ]}
          />
        </div>
        <Switch
          label={`Skip posts about events older than ${String(DISCORD_OLD_DROP_HOURS)} hours`}
          checked={settings.skipOldDrops}
          disabled={update.isPending}
          onChange={(skipOldDrops) => {
            update.mutate({ skipOldDrops });
          }}
        />
        <p className="-mt-2 mb-0 text-xs text-text-3">
          The plugin keeps what it collects while the server is away and sends it later. With this
          off, those drops and milestones are posted too, with the time they happened.
        </p>
        <Switch
          label="Show skill, boss and coin icons as emojis"
          checked={settings.emojis}
          disabled={update.isPending}
          onChange={(emojis) => {
            update.mutate({ emojis });
          }}
        />
        <p className="-mt-2 mb-0 text-xs text-text-3">
          The bot makes the icons the plugin sent into emojis on its own Discord application, so
          Discord keeps a copy of them. Turning this off deletes them. In use:{' '}
          <span className="tabular-nums">
            {formatInt(state.emojiCount)} of {formatInt(DISCORD_EMOJI_LIMIT)}
          </span>
          .
        </p>
        {routes.some((route) => route.type === 'weekly_shared') && <WeeklySection state={state} />}
        <Row label="Waiting to be posted">
          <span className="tabular-nums">{outbox.waiting}</span>
        </Row>
        {outbox.lastError !== null && (
          <Row label="Last post that failed">
            <span className="text-right">
              {outbox.lastError}
              {outbox.lastErrorAt !== null && (
                <span className="block text-xs text-text-3">
                  {format.dateTime(outbox.lastErrorAt)}
                </span>
              )}
            </span>
          </Row>
        )}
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
        <PostsCard state={state.data} />
        <ApiKeyCard state={state.data} />
      </>
    );
  }
  return <SettingsLayout section="discord">{body}</SettingsLayout>;
}
