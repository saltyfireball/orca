// The owner's deputy (BAD-1505, FORK.md "The owner's deputy"): name one bot that may manage every
// automation and create bots for you, here and on paired servers, and read what it did. Only this
// screen sets it: `orca settings` refuses the key, and the host checks it for the bot's own chat.
import React, { useCallback, useEffect, useState } from 'react'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  FORK_DEPUTY_LOG_METHOD,
  forkDeputyByLine,
  readForkDeputyGrant,
  type ForkDeputyLogEntry
} from '../../../../shared/fork/deputy'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { getIntlLocale } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  SettingsRow,
  SettingsSubsectionHeader
} from '../../components/settings/form-controls/SettingsFormControls'

type Props = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

const LOCAL = { kind: 'local' } as const
const CALL_TIMEOUT_MS = 15_000
const LOG_LIMIT = 20

type BotRow = { id: string; name: string }

function useDeputyData(): {
  bots: BotRow[]
  log: ForkDeputyLogEntry[]
  error: string | null
  refresh: () => Promise<void>
} {
  const [bots, setBots] = useState<BotRow[]>([])
  const [log, setLog] = useState<ForkDeputyLogEntry[]>([])
  const [error, setError] = useState<string | null>(null)
  const refresh = useCallback(async () => {
    try {
      const listed = await callRuntimeRpc<{ bots: BotRow[] }>(
        LOCAL,
        'bots.list',
        {},
        { timeoutMs: CALL_TIMEOUT_MS }
      )
      setBots(listed.bots.map(({ id, name }) => ({ id, name })))
      const read = await callRuntimeRpc<{ entries: ForkDeputyLogEntry[] }>(
        LOCAL,
        FORK_DEPUTY_LOG_METHOD,
        { limit: LOG_LIMIT },
        { timeoutMs: CALL_TIMEOUT_MS }
      )
      setLog(read.entries)
      setError(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }, [])
  useEffect(() => {
    void refresh()
  }, [refresh])
  return { bots, log, error, refresh }
}

export function ForkDeputySetting({ settings, updateSettings }: Props): React.JSX.Element {
  const t = useTranslate()
  const grant = readForkDeputyGrant(settings)
  const { bots, log, error, refresh } = useDeputyData()
  const [picked, setPicked] = useState('')
  const [ownerName, setOwnerName] = useState(grant?.ownerName ?? '')
  const current = grant ? (bots.find((bot) => bot.id === grant.botId)?.name ?? grant.botName) : null

  const grantTo = (botId: string): void => {
    const bot = bots.find((entry) => entry.id === botId)
    if (!bot) {
      return
    }
    const name = ownerName.trim()
    updateSettings({
      forkDeputyGrant: {
        botId: bot.id,
        botName: bot.name,
        ...(name ? { ownerName: name.slice(0, 80) } : {}),
        grantedAt: Date.now()
      }
    })
  }

  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={t('fork.deputy.title', 'Deputy')}
        description={t(
          'fork.deputy.description',
          "Name one bot as your deputy. From its own chat it may create, edit, turn on or off, run and remove any automation (its own, yours or any bot's) and create bots you ask for, on this computer and on paired servers, with no Create bot card. Each one is recorded as done by it for you, below and on the automation or bot. It gets no token: Orca checks the grant for that bot's chat. Deleting bots, their homes or chats, secrets and sign-ins, money, force pushes, sending to other people, guards and caps stay yours."
        )}
      />
      <SettingsRow
        label={t('fork.deputy.current', 'Deputy')}
        description={
          error ??
          (grant && current
            ? t('fork.deputy.since', '{{by}}, since {{when}}.', {
                by: forkDeputyByLine({ bot: current, ownerName: grant.ownerName }),
                when: new Date(grant.grantedAt).toLocaleString(getIntlLocale())
              })
            : t('fork.deputy.none', 'None. No bot acts for you.'))
        }
        control={
          grant ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => updateSettings({ forkDeputyGrant: null })}
            >
              {t('fork.deputy.off', 'Turn off')}
            </Button>
          ) : (
            <div className="flex items-center gap-2">
              <select
                aria-label={t('fork.deputy.pick', 'Bot')}
                className="h-8 rounded-md border border-input bg-background px-2 text-sm"
                value={picked}
                onChange={(event) => setPicked(event.target.value)}
              >
                <option value="">{t('fork.deputy.pickNone', 'Pick a bot')}</option>
                {bots.map((bot) => (
                  <option key={bot.id} value={bot.id}>
                    {bot.name}
                  </option>
                ))}
              </select>
              <Button
                size="sm"
                variant="outline"
                disabled={!picked}
                onClick={() => grantTo(picked)}
              >
                {t('fork.deputy.make', 'Make deputy')}
              </Button>
            </div>
          )
        }
      />
      {grant ? null : (
        <SettingsRow
          label={t('fork.deputy.ownerName', 'Your name on its work')}
          description={t(
            'fork.deputy.ownerNameHelp',
            'Records show "BOT for NAME". Empty shows "BOT for you".'
          )}
          control={
            <input
              aria-label={t('fork.deputy.ownerName', 'Your name on its work')}
              className="h-8 w-40 rounded-md border border-input bg-background px-2 text-sm"
              value={ownerName}
              maxLength={80}
              onChange={(event) => setOwnerName(event.target.value)}
            />
          }
        />
      )}
      <SettingsRow
        label={t('fork.deputy.log', 'What it did')}
        description={t(
          'fork.deputy.logHelp',
          'The newest {{count}} acts on this computer and the paired servers it reached through it. Also `orca deputy log`.',
          { count: LOG_LIMIT }
        )}
        control={
          <Button size="sm" variant="ghost" onClick={() => void refresh()}>
            {t('fork.deputy.refresh', 'Refresh')}
          </Button>
        }
      />
      {log.length > 0 ? (
        <ul className="space-y-1 font-mono text-xs text-muted-foreground" data-fork-deputy-log="">
          {log.map((entry) => (
            <li key={`${entry.at}-${entry.action}-${entry.target?.id ?? ''}`}>
              {new Date(entry.at).toLocaleString(getIntlLocale())} {forkDeputyByLine(entry)}{' '}
              {entry.action}
              {entry.environment ? ` @ ${entry.environment}` : ''}{' '}
              {entry.target?.name ?? entry.target?.id ?? ''}
              {entry.ok ? '' : ` (${entry.error ?? t('fork.deputy.failed', 'failed')})`}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}
