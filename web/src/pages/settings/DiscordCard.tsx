import { BRANDING, type DiscordLinkCodeResponse } from '@fireside/shared';
import { useState } from 'react';
import { useDiscordLink, useDiscordLinkCode, useDiscordUnlink } from '@/api/auth';
import { formErrorMessage } from '@/api/users';
import { Card, CardHeader } from '@/components/Card';
import { CopyButton } from '@/components/CopyButton';
import { Button } from '@/components/ui/button';
import { useFormat } from '@/hooks/useFormat';
import { useNow } from '@/hooks/useNow';

// Settings → Profile: "Discord". Only shown when the server's Discord bot is on
// (docs/discord.md). Linking: a one-time code here, typed into `/fireside link`
// in Discord. The code is only kept in this page; a reload needs a new one.

const COMMAND = `/${BRANDING.shortName}`;

/** Whole minutes left until `expiresAt`, at least 1 while it hasn't passed. */
function minutesLeft(expiresAt: string, now: number): number {
  return Math.max(1, Math.ceil((Date.parse(expiresAt) - now) / 60_000));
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
  if (!status.data?.enabled) return null;

  const { linkedAt, account } = status.data;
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
          since {format.dateTime(linkedAt)}. The bot knows you are this {BRANDING.displayName} user
          when you use {COMMAND} commands.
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
    </Card>
  );
}
