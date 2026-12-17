// The Share dialog's sign-in for a bot on a paired server (BAD-1944, FORK.md "A paired server's
// cloud"): the server reads and publishes the link with its own sign-in, so Sign in signs that server
// in (or says what stands in the way, such as another cloud), never this computer; once the server is
// signed in the dialog reads the link again.
import React, { useEffect, useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import { BotHostSignInControl } from '@/components/bots/BotConnectorsHostNotice'
import {
  BotHostSignInBlocked,
  useBotHostSignInFromHere
} from '@/components/bots/bot-host-sign-in-from-here'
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
  if (from === null) {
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
