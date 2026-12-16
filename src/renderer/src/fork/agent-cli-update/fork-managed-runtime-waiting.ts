// BAD-1865: the row for Orca's own copy of an agent says which newer release it waits a day for,
// and when it updates to it. The menu's Update to installs at once.
import { getIntlLocale } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { ManagedRuntimeInstallState } from '../../../../shared/agent-launch/installation/managed-runtime-install'

export function forkManagedRuntimeWaitingText(
  t: Translate,
  waiting: ManagedRuntimeInstallState['forkWaiting']
): string | null {
  if (!waiting || !Number.isFinite(waiting.installAt)) {
    return null
  }
  return t(
    'fork.managedRuntime.waiting',
    'Updates to {{version}} after {{when}}, a day after this computer first saw it.',
    {
      version: waiting.version,
      when: new Date(waiting.installAt).toLocaleString(getIntlLocale(), {
        dateStyle: 'medium',
        timeStyle: 'short'
      })
    }
  )
}
