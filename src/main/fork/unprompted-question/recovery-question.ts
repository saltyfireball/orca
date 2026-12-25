// BAD-2131 (FORK.md "Recovery questions never freeze the Mac app"): upstream's own unprompted
// questions. With no window to sit on, macOS runs them as an app-modal alert that stops the main
// process; there they wait for a visible window. Linux and Windows keep upstream's box.
import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import { isWindowlessLaunch } from '../../window/activation/foreground-activation-policy'
import { appWindowsOfKind, isAppWindowRendererCrashed } from '../../window/app-window-registry'
import { hasMainWindowBeenShown } from '../../window/visibility/main-window-visibility'
import { showUnpromptedMessageBox } from './unprompted-question'

type AskAtOnce = (options: MessageBoxOptions) => Promise<MessageBoxReturnValue>

/** Matches no button, so the recovery prompt neither reloads nor quits. */
const NO_BUTTON: MessageBoxReturnValue = { response: -1, checkboxChecked: false }

/** The app was replaced on disk. */
export function forkAskWhenVisible(
  options: MessageBoxOptions,
  askAtOnce: AskAtOnce
): Promise<MessageBoxReturnValue> {
  return process.platform === 'darwin' ? showUnpromptedMessageBox(options) : askAtOnce(options)
}

/** The main window's page keeps failing to load. */
export async function forkAskRendererRecovery(
  options: MessageBoxOptions,
  askAtOnce: AskAtOnce
): Promise<MessageBoxReturnValue> {
  if (process.platform !== 'darwin') {
    return askAtOnce(options)
  }
  const entry = appWindowsOfKind('main').at(-1)
  if (!entry) {
    return NO_BUTTON
  }
  const { window } = entry
  const contents = window.webContents
  const over = new AbortController()
  let closed = false
  const onClosed = (): void => {
    closed = true
    over.abort()
  }
  // The cancel button is Reload, which also lets a later crash ask again.
  const onLoaded = (): void => over.abort()
  window.once('closed', onClosed)
  if (isAppWindowRendererCrashed(entry)) {
    contents.once('did-finish-load', onLoaded)
  }
  try {
    // A launch window shows on first paint, which a dead page never reaches on macOS.
    if (!hasMainWindowBeenShown() && !isWindowlessLaunch()) {
      window.showInactive()
    }
    const answer = await showUnpromptedMessageBox({ ...options, signal: over.signal })
    return closed ? NO_BUTTON : answer
  } finally {
    window.off('closed', onClosed)
    contents.off('did-finish-load', onLoaded)
  }
}
