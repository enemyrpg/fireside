import {
  BRANDING,
  DISCORD_OLD_DROP_HOURS,
  type DiscordLinkCodeResponse,
  type DiscordPostNames,
  type DiscordSharing,
} from '@fireside/shared';
import { useState } from 'react';
import { useDiscordLink, useDiscordLinkCode, useDiscordUnlink } from '@/api/auth';
import { useDiscordPosts, useSetDiscordPosts } from '@/api/discord';
import { Switch } from '@/components/Switch';
import { formErrorMessage } from '@/api/users';
import { Card, CardHeader } from '@/components/Card';
import { CopyButton } from '@/components/CopyButton';
import { Button } from '@/components/ui/button';
import { useFormat } from '@/hooks/useFormat';
import { useNow } from '@/hooks/useNow';
import { routeText } from './discordRoutes';

// Settings → Profile: "Discord". Only shown when the server's Discord bot is on
// (docs/discord.md). Linking: a one-time code here, typed into `/fireside link`
// in Discord. The code is only kept in this page; a reload needs a new one.
// Posts: the user's own choice, per OSRS account, to let the bot post their
// drops, pets, levels and other milestones in the server's channels. Off unless they turn it on.

const COMMAND = `/${BRANDING.shortName}`;

/** Whole minutes left until `expiresAt`, at least 1 while it hasn't passed. */
function minutesLeft(expiresAt: string, now: number): number {
  return Math.max(1, Math.ceil((Date.parse(expiresAt) - now) / 60_000));
}

const NAMES_TEXT: Record<DiscordPostNames, string> = {
  osrs: 'your OSRS name',
  discord: 'your Discord name as a mention (if you have linked Discord), which never pings',
  both: 'your OSRS name and your Discord name as a mention (if you have linked Discord), which never pings',
};

/** What the server posts, as the admin chose it. Users only see it (the same text as `/fireside posts`). */
function SharingSummary({ sharing }: { sharing: DiscordSharing }) {
  return (
    <section
      aria-label="What is shared"
      className="rounded-md border border-border bg-page px-3 py-2 text-xs"
    >
      <h4 className="m-0 mb-1 text-xs font-semibold">What is shared</h4>
      {sharing.routes.length === 0 ? (
        <p className="m-0 text-text-2">
          Nothing right now: the admin hasn&apos;t turned on any posts.
        </p>
      ) : (
        <>
          <ul className="m-0 mb-1 list-disc pl-4">
            {sharing.routes.map((route, index) => (
              // Routes have no ID here (users never see channel IDs); the order is the admin's.
              <li key={index}>
                {routeText(route, sharing.weeklyMinPlayers)}, in #{route.channelName}
              </li>
            ))}
          </ul>
          <p className="m-0 text-text-2">Posts show {NAMES_TEXT[sharing.postNames]}.</p>
          <p className="m-0 text-text-2">
            {sharing.skipOldDrops
              ? `Events that reach the server more than ${String(DISCORD_OLD_DROP_HOURS)} hours late are not posted.`
              : 'Events that reach the server late are posted too, with the time they happened.'}
          </p>
        </>
      )}
    </section>
  );
}

function PostsSection() {
  const posts = useDiscordPosts(true);
  const set = useSetDiscordPosts();
  if (!posts.data) return null;
  const { available, accounts, sharing } = posts.data;
  // Shown while the admin has a route, and always while one is on, so it can be turned off.
  if (!available && !accounts.some((account) => account.enabled)) return null;
  const weeklyOffered = sharing.routes.some((route) => route.type === 'weekly_account');
  return (
    <section
      aria-label="Posts in Discord"
      className="mt-5 flex flex-col gap-3 border-t border-border pt-4"
    >
      <h3 className="m-0 text-sm font-semibold">Posts in Discord</h3>
      <p className="m-0 text-xs text-text-2">
        Post my achievements in Discord: the bot posts drops and milestones from the accounts you
        turn on here in the server&apos;s channels, where everyone in them can see them. The admin
        chooses the channels and what is posted. Posts already made stay in Discord. You can also
        use <code>{COMMAND} posts</code> in Discord.
      </p>
      <SharingSummary sharing={sharing} />
      {accounts.length === 0 ? (
        <p className="m-0 text-xs text-text-2">No OSRS accounts yet.</p>
      ) : (
        accounts.map((account) => {
          const label = account.name ?? `Account ${String(account.accountId)}`;
          return (
            <div key={account.accountId} className="flex flex-col gap-2">
              <Switch
                label={label}
                checked={account.enabled}
                disabled={set.isPending}
                onChange={(enabled) => {
                  set.mutate({ accountId: account.accountId, enabled });
                }}
              />
              {/* Only with posts on, and while the admin posts weekly summaries (or it is on). */}
              {account.enabled && (weeklyOffered || account.weekly) && (
                <div className="pl-6">
                  <Switch
                    label={`Also post ${label}'s weekly summary`}
                    checked={account.weekly}
                    disabled={set.isPending}
                    onChange={(weekly) => {
                      set.mutate({ accountId: account.accountId, weekly });
                    }}
                  />
                </div>
              )}
            </div>
          );
        })
      )}
      {set.isError && (
        <p role="alert" className="m-0 text-xs text-down">
          {formErrorMessage(set.error, "Couldn't save. Try again.")}
        </p>
      )}
    </section>
  );
}

export function DiscordCard() {
  const format = useFormat();
  const [made, setMade] = useState<DiscordLinkCodeResponse | undefined>();
  const now = useNow(5_000);
  // The code made here, until it is used (the link shows up) or too old.
  const waiting = made !== undefined && Date.parse(made.expiresAt) > now;
  const status = useDiscordLink(waiting);
  const makeCode = useDiscordLinkCode();
  const unlink = useDiscordUnlink();
  // With the bot off, a user who is still linked can unlink (their Discord
  // names stay stored until then; docs/data-collected.md#discord).
  if (!status.data || (!status.data.enabled && status.data.linkedAt === null)) return null;

  const { enabled, linkedAt, account } = status.data;
  // Shown only while the server still has it: a code used in Discord (and
  // perhaps unlinked since) or replaced elsewhere is gone there.
  const code =
    waiting && linkedAt === null && status.data.codeExpiresAt === made.expiresAt ? made : undefined;
  const newCode = () => {
    unlink.reset();
    makeCode.mutate(undefined, { onSuccess: setMade });
  };

  let body;
  if (linkedAt !== null) {
    body = (
      <>
        <p className="mt-0 mb-4 text-xs text-text-2">
          Linked to your Discord account
          {account?.username ? (
            <>
              {' '}
              <b className="font-semibold text-text">@{account.username}</b>
            </>
          ) : null}{' '}
          since {format.dateTime(linkedAt)}.{' '}
          {enabled
            ? `The bot knows you are this ${BRANDING.displayName} user when you use ${COMMAND} commands.`
            : 'The Discord bot is off on this server. Unlink to remove your Discord names from it.'}
        </p>
        <Button
          variant="outline"
          className="desk:self-start"
          disabled={unlink.isPending}
          onClick={() => {
            makeCode.reset();
            unlink.mutate();
          }}
        >
          {unlink.isPending ? 'Unlinking…' : 'Unlink Discord account'}
        </Button>
      </>
    );
  } else if (code !== undefined) {
    const left = minutesLeft(code.expiresAt, now);
    const command = `${COMMAND} link code:${code.code}`;
    body = (
      <section aria-label="Link code" className="flex flex-col gap-3">
        <p className="m-0 text-xs text-text-2">
          In the Discord server, type <code className="font-mono">{COMMAND} link</code> and enter
          this code, or paste the whole command.
        </p>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {/* Selectable, so it can be copied by hand if the clipboard is refused. */}
          <code className="min-w-0 flex-1 rounded-md bg-page px-2.5 py-2 font-mono text-table tracking-wider select-all">
            {code.code}
          </code>
          <CopyButton value={command} label="Copy command" />
        </div>
        <p className="m-0 text-xs text-text-2">
          Works once, until {format.clock(code.expiresAt)} (
          {left === 1 ? '1 minute' : `${String(left)} minutes`} left). This card shows the link when
          it&apos;s done.
        </p>
        <Button
          variant="ghost"
          className="desk:self-start"
          disabled={makeCode.isPending}
          onClick={newCode}
        >
          New code
        </Button>
      </section>
    );
  } else {
    body = (
      <>
        <p className="mt-0 mb-4 text-xs text-text-2">
          Not linked. Link your Discord account to use {COMMAND} commands in the Discord server as
          this {BRANDING.displayName} user.
          {status.data.codeExpiresAt !== null &&
            ` A code made earlier works until ${format.clock(status.data.codeExpiresAt)}; a new one replaces it.`}
        </p>
        <Button className="desk:self-start" disabled={makeCode.isPending} onClick={newCode}>
          {makeCode.isPending ? 'Making a code…' : 'Link Discord account'}
        </Button>
      </>
    );
  }

  const error = makeCode.isError
    ? formErrorMessage(makeCode.error, "Couldn't make a code. Try again.")
    : unlink.isError
      ? formErrorMessage(unlink.error, "Couldn't unlink. Try again.")
      : undefined;

  return (
    <Card>
      <CardHeader title="Discord" />
      {body}
      {error !== undefined && (
        <p role="alert" className="mt-2 mb-0 text-xs text-down">
          {error}
        </p>
      )}
      <PostsSection />
    </Card>
  );
}
