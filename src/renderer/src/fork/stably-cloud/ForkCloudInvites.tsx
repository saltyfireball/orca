// BAD-1957 (FORK.md "Blackfish Cloud sign-in by invite"): with the provider Blackfish, the owner
// invites a person to sign in by GitHub name or email, sees their invites and revokes one. Sharing a
// bot makes an invite too; those are listed here with the rest. BAD-2048: the owner releases an
// install's claim (another account holds its id) so the install claims it again.
import type { RpcMethodName } from '../../../../shared/rpc-contract/rpc-params-catalog.generated'
import React, { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  FORK_CLOUD_INVITES_ADD_METHOD,
  FORK_CLOUD_INVITES_LIST_METHOD,
  FORK_CLOUD_INVITES_RELEASE_INSTALL_METHOD,
  FORK_CLOUD_INVITES_REVOKE_METHOD,
  FORK_CLOUD_INSTALL_ID,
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
  const intlLocale = useIntlLocale()
  const [invites, setInvites] = useState<ForkCloudInvite[] | null>(null)
  const [invitee, setInvitee] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [install, setInstall] = useState('')
  const [released, setReleased] = useState<string | null>(null)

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

  const act = async (method: RpcMethodName, params: unknown): Promise<void> => {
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

  const release = async (machineId: string): Promise<void> => {
    setBusy(true)
    try {
      const answer = await callRuntimeRpc<{ released: boolean }>(
        LOCAL,
        FORK_CLOUD_INVITES_RELEASE_INSTALL_METHOD,
        { machineId },
        { timeoutMs: CALL_TIMEOUT_MS }
      )
      setError(null)
      setInstall('')
      setReleased(
        answer.released
          ? t(
              'fork.cloudInvites.released',
              'Released. The install that owns {{id}} claims it again at its next sign-in check.',
              { id: machineId }
            )
          : t('fork.cloudInvites.notHeld', 'No account held {{id}}.', { id: machineId })
      )
    } catch (caught) {
      setReleased(null)
      setError(messageOf(caught))
    } finally {
      setBusy(false)
    }
  }

  const date = (at: number): string =>
    new Date(at).toLocaleDateString(intlLocale, { dateStyle: 'medium' })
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
  const installId = install.trim()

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
      <SettingsRow
        label={t('fork.cloudInvites.releaseLabel', 'Release an install')}
        description={t(
          'fork.cloudInvites.releaseDescription',
          "When another account holds an Orca install's id, that install is refused Blackfish Cloud tokens. Give its install id (in host-installation.json in its Orca data folder) to drop the claim; the install claims it again at its next sign-in check."
        )}
        control={
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              if (FORK_CLOUD_INSTALL_ID.test(installId)) {
                void release(installId)
              }
            }}
          >
            <Input
              value={install}
              onChange={(event) => setInstall(event.target.value)}
              placeholder={t('fork.cloudInvites.releasePlaceholder', 'Install id')}
              aria-label={t('fork.cloudInvites.releaseLabel', 'Release an install')}
              className="w-56"
              disabled={busy}
            />
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={busy || !FORK_CLOUD_INSTALL_ID.test(installId)}
            >
              {t('fork.cloudInvites.release', 'Release')}
            </Button>
          </form>
        }
      />
      {released ? <p className="text-sm text-muted-foreground">{released}</p> : null}
    </div>
  )
}
