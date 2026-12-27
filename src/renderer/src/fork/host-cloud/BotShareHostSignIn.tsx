// The Share dialog's sign-in for a bot on a paired server (BAD-1944, FORK.md "A paired server's
// cloud"): the server reads and publishes the link with its own sign-in, so Sign in signs that server
// in (or says what stands in the way, such as another cloud), never this computer; once the server is
// signed in the dialog reads the link again. While the server waits on the browser, its code shows on
// a row of its own across the footer (BAD-1949), not squeezed into the button's place.
import React, { useEffect, useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useBotHostOrcaAccount, useBotHostSignIn } from '@/lib/bot-host-orca-account'
import {
  BotHostSignInControl,
  SignInWaiting
} from '@/components/bots/connectors/BotConnectorsHostNotice'
import {
  BotHostSignInBlocked,
  useBotHostSignInFromHere
} from '@/components/bots/hosts/bot-host-sign-in-from-here'
import type { Bot } from '../../../../shared/bot-types'

export function BotShareHostSignIn({
  bot,
  host,
  onSignedIn
}: {
  bot: Bot
  host: string
  onSignedIn: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const account = useBotHostOrcaAccount(bot.hostId)
  const from = useBotHostSignInFromHere(bot.hostId)
  const waiting = useBotHostSignIn(bot.hostId).phase === 'waiting'
  // A new sign-in, or the same account signed in again, changes this; only then is the link re-read.
  const signIn =
    account?.state === 'signed-in'
      ? `${account.userId ?? ''}:${account.lastConfirmedAt ?? ''}:${account.cloudProvider ?? ''}`
      : null
  const last = useRef(signIn)
  const reread = useRef(onSignedIn)
  reread.current = onSignedIn
  useEffect(() => {
    if (signIn !== null && signIn !== last.current) {
      reread.current()
    }
    last.current = signIn
  }, [signIn])
  // BAD-1949: the wait and its code are BotShareHostSignInWait's row.
  if (from === null || (from === 'start' && waiting)) {
    return null
  }
  return (
    <div className="min-w-0 flex-1 text-xs text-muted-foreground">
      {from === 'start' ? (
        <BotHostSignInControl
          hostId={bot.hostId}
          host={host}
          bot={bot}
          label={
            account?.state === 'signed-out'
              ? t('fork.hostCloud.signIn.start', 'Sign in on {{host}}', { host })
              : t('fork.hostCloud.signIn.again', 'Sign {{host}} in again', { host })
          }
          firstSignIn={account?.state === 'signed-out'}
        />
      ) : (
        <BotHostSignInBlocked hostId={bot.hostId} host={host} why={from} />
      )}
    </div>
  )
}

/** The server's wait on the browser, with the code its approval page asks to match; null otherwise. */
export function BotShareHostSignInWait({
  bot,
  host,
  className
}: {
  bot: Bot
  host: string
  className?: string
}): React.JSX.Element | null {
  const account = useBotHostOrcaAccount(bot.hostId)
  const signIn = useBotHostSignIn(bot.hostId)
  if (signIn.phase !== 'waiting') {
    return null
  }
  return (
    <div className={cn('text-xs', className)}>
      <SignInWaiting
        hostId={bot.hostId}
        view={signIn}
        firstSignIn={account?.state === 'signed-out'}
        host={host}
      />
    </div>
  )
}
