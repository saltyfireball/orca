// BAD-1829: a person's create refused because the disk is nearly full shows the host's reason with
// Create anyway; pressing it creates (the request then carries forkCreateAnyway), anything else
// leaves the refusal as the create's error. BAD-1857: an archived workspace's restore asks the same
// with Restore anyway.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { isForkLowDiskCreateRefusal } from '../../../../shared/fork/low-disk-create'

export function forkAskCreateAnyway(
  error: unknown,
  label = translate('fork.lowDiskCreate.createAnyway', 'Create anyway')
): Promise<boolean> {
  if (!isForkLowDiskCreateRefusal(error)) {
    return Promise.resolve(false)
  }
  const message = error instanceof Error ? error.message : String(error)
  return new Promise((resolve) => {
    let settled = false
    const settle = (answer: boolean) => {
      if (!settled) {
        settled = true
        resolve(answer)
      }
    }
    toast.warning(message, {
      duration: 60_000,
      action: {
        label,
        onClick: () => settle(true)
      },
      cancel: {
        label: translate('fork.lowDiskCreate.cancel', 'Cancel'),
        onClick: () => settle(false)
      },
      onDismiss: () => settle(false),
      onAutoClose: () => settle(false)
    })
  })
}
