// BAD-1817: the agent CLI updates row names the release a host on auto still waits on, and when it
// installs (a day after that host first saw it).
import { getIntlLocale } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export type ForkAgentCliWaiting = { version: string; installAt: number }

export function forkAgentCliWaitingText(
  t: Translate,
  waiting: ForkAgentCliWaiting | undefined
): string | undefined {
  if (!waiting || !Number.isFinite(waiting.installAt)) {
    return undefined
  }
  return t(
    'fork.agentCliUpdate.waiting',
    'Claude {{version}} installs after {{when}}, a day after this computer first saw it. Update now from the CLI updates list.',
    {
      version: waiting.version,
      when: new Date(waiting.installAt).toLocaleString(getIntlLocale(), {
        dateStyle: 'medium',
        timeStyle: 'short'
      })
    }
  )
}
