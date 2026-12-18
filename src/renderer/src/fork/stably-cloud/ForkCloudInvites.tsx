// BAD-1957 (FORK.md "Blackfish Cloud sign-in by invite"): with the provider Blackfish, the owner
// invites a person to sign in by GitHub name or email, sees their invites and revokes one. Sharing a
// bot makes an invite too; those are listed here with the rest.
import React, { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { getIntlLocale } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  FORK_CLOUD_INVITES_ADD_METHOD,
  FORK_CLOUD_INVITES_LIST_METHOD,
  FORK_CLOUD_INVITES_REVOKE_METHOD,
  type ForkCloudInvite,
  type ForkCloudInvitesList
} from '../../../../shared/fork/blackfish-login-invites'
import { SettingsRow } from '../../components/settings/form-controls/SettingsFormControls'

const LOCAL = { kind: 'local' } as const
const CALL_TIMEOUT_MS = 20_000

const messageOf = (caught: unknown): string =>
  caught instanceof Error ? caught.message : String(caught)

export function ForkCloudInvites(): React.JSX.Element {
  const t = useTranslate()
  const [invites, setInvites] = useState<ForkCloudInvite[] | null>(null)
  const [invitee, setInvitee] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    try {
      const answer = await callRuntimeRpc<ForkCloudInvitesList>(
        LOCAL,
        FORK_CLOUD_INVITES_LIST_METHOD,
        undefined,
        { timeoutMs: CALL_TIMEOUT_MS }
      )
      setInvites(answer.invites)
      setError(null)
    } catch (caught) {
      setError(messageOf(caught))
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const act = async (method: string, params: unknown): Promise<void> => {
    setBusy(true)
    try {
      await callRuntimeRpc(LOCAL, method, params, { timeoutMs: CALL_TIMEOUT_MS })
      setError(null)
      if (method === FORK_CLOUD_INVITES_ADD_METHOD) {
        setInvitee('')
      }
      await refresh()
    } catch (caught) {
      setError(messageOf(caught))
    } finally {
      setBusy(false)
    }
  }

  const date = (at: number): string =>
    new Date(at).toLocaleDateString(getIntlLocale(), { dateStyle: 'medium' })
  const stateOf = (invite: ForkCloudInvite): string => {
    switch (invite.status) {
      case 'accepted':
        return invite.acceptedLogin
          ? t('fork.cloudInvites.acceptedBy', 'Signed in as {{login}}', {
              login: invite.acceptedLogin
            })
          : t('fork.cloudInvites.accepted', 'Signed in')
      case 'pending':
        return t('fork.cloudInvites.pending', 'Waiting, until {{date}}', {
          date: date(invite.expiresAt)
        })
      case 'expired':
        return t('fork.cloudInvites.expired', 'Expired')
      case 'revoked':
        return t('fork.cloudInvites.revoked', 'Revoked')
    }
  }
  const open = (invites ?? []).filter(
    (invite) => invite.status === 'pending' || invite.status === 'accepted'
  )
  const trimmed = invitee.trim()

  return (
    <div className="space-y-2">
      <SettingsRow
        label={t('fork.cloudInvites.label', 'Invite someone')}
        description={t(
          'fork.cloudInvites.description',
          "Blackfish Cloud is open by invite. Give a person's GitHub name or an email their GitHub account has verified; they sign in with GitHub and keep access until you revoke it. Sharing a bot with someone invites them too, and removing them from the bot revokes that invite."
        )}
        control={
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              if (trimmed) {
                void act(FORK_CLOUD_INVITES_ADD_METHOD, { invitee: trimmed })
              }
            }}
          >
            <Input
              value={invitee}
              onChange={(event) => setInvitee(event.target.value)}
              placeholder={t('fork.cloudInvites.placeholder', 'GitHub name or email')}
              aria-label={t('fork.cloudInvites.label', 'Invite someone')}
              className="w-56"
              disabled={busy}
            />
            <Button type="submit" size="sm" disabled={busy || !trimmed}>
              {t('fork.cloudInvites.invite', 'Invite')}
            </Button>
          </form>
        }
      />
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {open.length > 0 ? (
        <ul className="space-y-1">
          {open.map((invite) => (
            <li key={invite.id} className="flex items-center justify-between gap-3 text-sm">
              <span className="min-w-0 truncate">
                <span className="font-medium">{invite.invitee}</span>
                <span className="text-muted-foreground">
                  {' '}
                  {stateOf(invite)}
                  {invite.source === 'bot-share'
                    ? ` ${t('fork.cloudInvites.fromShare', '(bot share)')}`
                    : ''}
                </span>
              </span>
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void act(FORK_CLOUD_INVITES_REVOKE_METHOD, { id: invite.id })}
              >
                {t('fork.cloudInvites.revoke', 'Revoke')}
              </Button>
            </li>
          ))}
        </ul>
      ) : invites && !error ? (
        <p className="text-sm text-muted-foreground">
          {t('fork.cloudInvites.none', 'No open invites.')}
        </p>
      ) : null}
    </div>
  )
}
