// Update failure pill (BAD-1854, FORK.md "Update check failures in the trace"): the sidebar's
// failed-update row read "Orca failed" with a Retry button, naming neither what failed nor why.
// It now says whether the check or the update failed, and its tooltip carries the reason.
import { updaterMessageText } from '@/app-shell/updates/updater-message-copy'
import type { Translate } from '@/i18n/use-translate'
import type { UpdateStatus } from '../../../../shared/updater/update-status-types'

export function updateFailurePill(
  status: UpdateStatus,
  t: Translate
): { label: string; title: string | undefined } {
  if (status.state !== 'error') {
    return { label: t('fork.updateFailurePill.updateFailed', 'Update failed'), title: undefined }
  }
  // A version means the update itself (download or install) failed; without one, the check did.
  const label = status.version
    ? t('fork.updateFailurePill.updateFailed', 'Update failed')
    : t('fork.updateFailurePill.checkFailed', 'Update check failed')
  const reason = updaterMessageText(status).trim()
  return { label, title: reason ? `${label}: ${reason}` : undefined }
}
