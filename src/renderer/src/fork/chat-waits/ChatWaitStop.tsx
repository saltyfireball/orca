// BAD-1861 (FORK.md "An ordinary chat sets a saved wait"): the saved card of a chat's wait (a
// project automation that runs once, no bot) has Stop, which deletes the wait unrun.
import { useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { botErrorMessage } from '@/components/bots/core/bot-presentation'
import { deleteAutomationForTarget } from '@/components/automations/hosts/automation-host-client'
import { RUN_LINK_BUTTON } from '@/components/native-chat/automation-run/automation-run-link-button'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { BotAutomationFacts } from '../../../../shared/bots/automations/bot-automation-rows'

/** Stop on a chat wait's card; nothing for any other automation. */
export function ForkChatWaitStop({
  automation,
  target
}: {
  automation: Pick<BotAutomationFacts, 'id' | 'once' | 'bot'>
  target: RuntimeClientTarget | null | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  const [state, setState] = useState<'waiting' | 'stopping' | 'stopped'>('waiting')
  if (!automation.once || automation.bot) {
    return null
  }
  if (state === 'stopped') {
    return (
      <span className="text-xs text-muted-foreground">{t('fork.chatWait.stopped', 'Stopped')}</span>
    )
  }
  return (
    <button
      type="button"
      className={RUN_LINK_BUTTON}
      disabled={state === 'stopping'}
      onClick={() => {
        setState('stopping')
        void deleteAutomationForTarget(
          { id: automation.id, runContext: null },
          target?.kind === 'environment'
            ? { kind: 'environment', environmentId: target.environmentId }
            : { kind: 'local' }
        )
          .then(() => setState('stopped'))
          .catch((error: unknown) => {
            setState('waiting')
            toast.error(botErrorMessage(error))
          })
      }}
    >
      {t('fork.chatWait.stop', 'Stop')}
    </button>
  )
}
