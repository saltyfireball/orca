// BAD-2358 (FORK.md "Backup of Orca's own state"): the daily encrypted backup of this computer. Also
// `orca backup`, which does the same on a paired server.
import React, { useCallback, useEffect, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { errorMessage } from '#shared/errors/error-message'
import type { RpcMethodName } from '#shared/rpc-contract/rpc-params-catalog.generated'
import {
  FORK_STATE_BACKUP_KEY_METHOD,
  FORK_STATE_BACKUP_RUN_METHOD,
  FORK_STATE_BACKUP_SET_METHOD,
  FORK_STATE_BACKUP_STATUS_METHOD,
  type ForkStateBackupKeyResult,
  type ForkStateBackupSetResult,
  type ForkStateBackupStatus
} from '#shared/fork/state-backup'
import {
  SettingsRow,
  SettingsSubsectionHeader,
  SettingsSwitchRow
} from '../../components/settings/form-controls/SettingsFormControls'

const LOCAL = { kind: 'local' } as const
const CALL_TIMEOUT_MS = 15_000
const RUNNING_POLL_MS = 2_000
const KEEP_CHOICES = [3, 7, 14, 30, 90]

const call = <T,>(method: RpcMethodName, params: Record<string, unknown> = {}): Promise<T> =>
  callRuntimeRpc<T>(LOCAL, method, params, { timeoutMs: CALL_TIMEOUT_MS })

export function ForkStateBackupSetting(): React.JSX.Element {
  const t = useTranslate()
  const keepId = useId()
  const [status, setStatus] = useState<ForkStateBackupStatus | null>(null)
  const [shown, setShown] = useState<ForkStateBackupKeyResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    try {
      setStatus(await call<ForkStateBackupStatus>(FORK_STATE_BACKUP_STATUS_METHOD))
    } catch (caught) {
      setError(errorMessage(caught))
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (!status?.running) {
      return
    }
    const timer = setTimeout(() => void refresh(), RUNNING_POLL_MS)
    return () => clearTimeout(timer)
  }, [status, refresh])

  const act = async (step: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await step()
    } catch (caught) {
      setError(errorMessage(caught))
    }
    await refresh()
    setBusy(false)
  }

  const switchOn = async (folder: string, keep?: number): Promise<void> => {
    const { key } = await call<ForkStateBackupSetResult>(FORK_STATE_BACKUP_SET_METHOD, {
      on: true,
      folder,
      ...(keep === undefined ? {} : { keep })
    })
    if (key) {
      setShown({ key })
    }
  }

  const pickFolder = async (): Promise<void> => {
    const picked = await window.api.shell.pickDirectory(
      status?.folder ? { defaultPath: status.folder } : {}
    )
    if (picked) {
      await switchOn(picked)
    }
  }

  const toggle = async (): Promise<void> => {
    if (status?.on) {
      await call(FORK_STATE_BACKUP_SET_METHOD, { on: false })
    } else if (status?.folder) {
      await switchOn(status.folder)
    } else {
      await pickFolder()
    }
  }

  const refusal = status?.cannotProtectKey ?? null
  const choices = [...new Set([...KEEP_CHOICES, status?.keep ?? 7])].sort((a, b) => a - b)

  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={t('fork.stateBackup.title', 'Backup')}
        description={t(
          'fork.stateBackup.description',
          "Writes your chats, bots, automations, projects and settings to one encrypted file a day, in a folder you pick. Workspace files and the agents' own transcripts are not in it, and neither are open tabs, sign-ins, API keys, paired devices and servers, or shared bots. To put one back, quit Orca and run `orca backup restore <file>` in a terminal. For a server, use `orca backup on <folder> --environment <name>`."
        )}
      />
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      <SettingsSwitchRow
        label={t('fork.stateBackup.enabledLabel', 'Back up once a day')}
        description={
          refusal
            ? t(
                'fork.stateBackup.refused',
                'Cannot be switched on: the key cannot be kept safe here. {{reason}}',
                { reason: refusal }
              )
            : t(
                'fork.stateBackup.enabledHelp',
                'Off until you pick a folder. Best on another disk or in a synced folder.'
              )
        }
        checked={status?.on === true}
        disabled={busy || !status || (refusal !== null && !status.on)}
        onChange={() => void act(toggle)}
      />
      {status?.folder ? (
        <SettingsRow
          label={t('fork.stateBackup.folder', 'Folder')}
          description={<span className="break-all">{status.folder}</span>}
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={busy || refusal !== null}
              onClick={() => void act(pickFolder)}
            >
              {t('fork.stateBackup.choose', 'Choose...')}
            </Button>
          }
        />
      ) : null}
      {status?.on && status.folder ? (
        <SettingsRow
          label={t('fork.stateBackup.keep', 'Backups to keep')}
          labelId={keepId}
          description={t(
            'fork.stateBackup.keepHelp',
            'Older ones are removed. Only files this Orca wrote are.'
          )}
          control={
            <Select
              value={String(status.keep)}
              disabled={busy}
              onValueChange={(value) =>
                void act(() => switchOn(status.folder ?? '', Number(value)))
              }
            >
              <SelectTrigger size="sm" aria-labelledby={keepId}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {choices.map((count) => (
                  <SelectItem key={count} value={String(count)}>
                    {count}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      ) : null}
      {status?.on ? (
        <SettingsRow
          label={t('fork.stateBackup.last', 'Last backup')}
          description={<LastBackup status={status} />}
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={busy || status.running}
              onClick={() => void act(() => call(FORK_STATE_BACKUP_RUN_METHOD))}
            >
              {t('fork.stateBackup.now', 'Back up now')}
            </Button>
          }
        />
      ) : null}
      {status?.hasKey ? (
        <BackupKey status={status} shown={shown} setShown={setShown} busy={busy} act={act} />
      ) : null}
    </section>
  )
}

/** Shows the key when a person asks, and once when one is made. */
function BackupKey({
  status,
  shown,
  setShown,
  busy,
  act
}: {
  status: ForkStateBackupStatus
  shown: ForkStateBackupKeyResult | null
  setShown: (shown: ForkStateBackupKeyResult | null) => void
  busy: boolean
  act: (step: () => Promise<void>) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <SettingsRow
        label={t('fork.stateBackup.key', 'Key')}
        description={
          status.keyWarning ??
          t(
            'fork.stateBackup.keyHelp',
            'Nobody can open a backup without it. Keep it somewhere else, such as a password manager.'
          )
        }
        control={
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void act(async () =>
                  setShown(
                    shown
                      ? null
                      : await call<ForkStateBackupKeyResult>(FORK_STATE_BACKUP_KEY_METHOD)
                  )
                )
              }
            >
              {shown ? t('fork.stateBackup.hide', 'Hide') : t('fork.stateBackup.show', 'Show key')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void act(async () =>
                  setShown(
                    await call<ForkStateBackupKeyResult>(FORK_STATE_BACKUP_KEY_METHOD, {
                      renew: true
                    })
                  )
                )
              }
            >
              {t('fork.stateBackup.renew', 'New key')}
            </Button>
          </div>
        }
      />
      {shown ? (
        <KeyLine
          label={t('fork.stateBackup.yourKey', 'Save this key now')}
          description={t(
            'fork.stateBackup.yourKeyHelp',
            'You need it to restore on another computer. Orca does not write it beside the backups.'
          )}
          value={shown.key}
        />
      ) : null}
      {shown?.earlierKey ? (
        <KeyLine
          label={t('fork.stateBackup.earlierKey', 'Earlier key')}
          description={t(
            'fork.stateBackup.earlierKeyHelp',
            'Backups made before now open only with this one. It is shown this once.'
          )}
          value={shown.earlierKey}
        />
      ) : null}
    </>
  )
}

function LastBackup({ status }: { status: ForkStateBackupStatus }): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const when = (at: number): string => new Date(at).toLocaleString(intlLocale)
  const { last, failure, running } = status
  return (
    <>
      {running ? (
        <span className="block">{t('fork.stateBackup.running', 'Being made now...')}</span>
      ) : null}
      {failure && !running ? (
        <span className="block text-destructive">
          {t('fork.stateBackup.failed', 'Failed {{when}}: {{error}} Tried again every hour.', {
            when: when(failure.at),
            error: failure.error
          })}
        </span>
      ) : null}
      {last ? (
        <span className="block break-all">
          {t('fork.stateBackup.lastAt', '{{when}}, {{size}} MB, {{path}}', {
            when: when(last.at),
            size: (last.bytes / 1e6).toFixed(1),
            path: last.path
          })}
        </span>
      ) : running || failure ? null : (
        <span className="block">{t('fork.stateBackup.never', 'None yet.')}</span>
      )}
    </>
  )
}

function KeyLine({
  label,
  description,
  value
}: {
  label: string
  description: string
  value: string
}): React.JSX.Element {
  const t = useTranslate()
  const [copied, setCopied] = useState<string | null>(null)
  return (
    <div className="space-y-2">
      <SettingsRow
        label={label}
        description={description}
        control={
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void window.api.ui.writeClipboardText(value).then(() => setCopied(value))
            }
          >
            {copied === value
              ? t('fork.stateBackup.copied', 'Copied')
              : t('fork.stateBackup.copy', 'Copy')}
          </Button>
        }
      />
      <code className="block rounded bg-muted px-2 py-1 font-mono text-xs break-all">{value}</code>
    </div>
  )
}
