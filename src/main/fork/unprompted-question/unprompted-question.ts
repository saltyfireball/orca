// BAD-2126 (FORK.md "A skill known to be malicious is refused"): a question nobody's click opened.
// On macOS Electron runs a message box with no parent window as an app-modal alert, which stops the
// whole main process until someone answers. So there it waits for a visible window and is a sheet on
// it. On Linux and Windows a box with no parent blocks nothing, so it opens at once as before.
import {
  dialog,
  type BrowserWindow,
  type MessageBoxOptions,
  type MessageBoxReturnValue
} from 'electron'
import { fullAppWindows, mainWindow, onAppWindowsChanged } from '../../window/app-window-registry'

/** `unanswered`: the wait was called off, or the window closed under the question. */
export type UnpromptedAnswer = MessageBoxReturnValue & { unanswered?: true }

function visibleWindow(): BrowserWindow | null {
  const windows = [mainWindow(), ...fullAppWindows().map((entry) => entry.window)]
  return windows.find((window) => window && !window.isDestroyed() && window.isVisible()) ?? null
}

function nextVisibleWindow(signal?: AbortSignal): Promise<BrowserWindow | null> {
  return new Promise((resolve) => {
    const watched = new Set<BrowserWindow>()
    const finish = (window: BrowserWindow | null): void => {
      stopWatching()
      signal?.removeEventListener('abort', giveUp)
      for (const each of watched) {
        each.off('show', check).off('restore', check).off('focus', check)
      }
      resolve(window)
    }
    const giveUp = (): void => finish(null)
    const check = (): void => {
      const window = visibleWindow()
      if (window) {
        finish(window)
        return
      }
      for (const { window: each } of fullAppWindows()) {
        if (!watched.has(each)) {
          watched.add(each)
          each.on('show', check).on('restore', check).on('focus', check)
        }
      }
    }
    const stopWatching = onAppWindowsChanged(check)
    signal?.addEventListener('abort', giveUp, { once: true })
    check()
  })
}

export async function showUnpromptedMessageBox(
  options: MessageBoxOptions
): Promise<UnpromptedAnswer> {
  const { signal } = options
  const unanswered: UnpromptedAnswer = {
    response: options.cancelId ?? 0,
    checkboxChecked: false,
    unanswered: true
  }
  if (signal?.aborted) {
    return unanswered
  }
  let window = visibleWindow()
  if (!window && process.platform !== 'darwin') {
    return dialog.showMessageBox(options)
  }
  window ??= await nextVisibleWindow(signal)
  if (!window) {
    return unanswered
  }
  // A closing window ends its sheet with the cancel button, which nobody pressed.
  let closing = false
  const onClose = (): void => {
    closing = true
  }
  window.once('close', onClose)
  try {
    const answer = await dialog.showMessageBox(window, options)
    return closing || signal?.aborted ? unanswered : answer
  } finally {
    window.off('close', onClose)
  }
}
