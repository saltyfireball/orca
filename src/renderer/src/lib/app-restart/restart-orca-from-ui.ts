import { toast } from 'sonner'
import type { Translate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { handleForkRestartHeld } from '@/fork/restart-guard-held-toast'

/**
 * Restarts Orca with a normal quit (flushes daemon checkpoints), toasting progress and failure.
 * `canReport` gates the failure path for callers that may have unmounted by then.
 */
export function restartOrcaFromUi(
  t: Translate,
  options: { canReport?: () => boolean; onFailed?: () => void } = {}
): void {
  toast.info(t('auto.components.sidebar.SidebarSettingsHelpMenu.5161eef55d', 'Restarting Orca…'))
  void window.api.app
    .restart()
    .then((result) => {
      // Fork (SLRM-1393): a restart the guard held shows a neutral toast and frees the caller.
      if (handleForkRestartHeld(result) && (!options.canReport || options.canReport())) {
        options.onFailed?.()
      }
    })
    .catch((error) => {
      if (options.canReport && !options.canReport()) {
        return
      }
      options.onFailed?.()
      toast.error(
        t('auto.components.sidebar.SidebarSettingsHelpMenu.4e8f5710d3', "Couldn't restart Orca."),
        { description: readIpcErrorDetail(error) }
      )
    })
}
