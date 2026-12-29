// BAD-2144: the paused operation named where workspace cleanup says why it kept a checkout.
import { translate } from '@/i18n/i18n'
import type { PausedOperation } from '../../../../shared/fork/paused-operation'

export function forkCleanupPausedLabel({ operation, autostash }: PausedOperation): string {
  if (!operation) {
    return translate('fork.cleanupPaused.autostash', 'Edits Git set aside (autostash)')
  }
  return autostash
    ? translate('fork.cleanupPaused.withAutostash', 'Paused {{operation}} with edits set aside', {
        operation
      })
    : translate('fork.cleanupPaused.operation', 'Paused {{operation}}', { operation })
}
