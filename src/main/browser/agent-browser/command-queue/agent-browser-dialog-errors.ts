import { BrowserError } from '../../browser-error'
import { getBrowserJavaScriptDialog } from '../../guest-lifecycle/prompts/browser-javascript-dialogs'
import type {
  BrowserJavaScriptDialog,
  BrowserJavaScriptDialogPrompt
} from '../../../../shared/browser/prompts/browser-javascript-dialog'
import { ellipsizeCodeUnits } from '../../../../shared/text/surrogate-safe-text-slice'

const DIALOG_MESSAGE_QUOTE_MAX_CHARS = 500

// Page-controlled text, so quote it and keep it short.
export function quoteDialogMessage({ message }: BrowserJavaScriptDialog): string {
  return JSON.stringify(ellipsizeCodeUnits(message, DIALOG_MESSAGE_QUOTE_MAX_CHARS))
}

export function dialogAnswerHint(
  dialog: BrowserJavaScriptDialogPrompt,
  browserPageId: string
): string {
  const target = `--page ${browserPageId}${dialog.dialogId ? ` --dialog-id ${dialog.dialogId}` : ''}`
  return dialog.type === 'prompt'
    ? `Answer it with \`orca dialog accept ${target} --text <answer>\` or \`orca dialog dismiss ${target}\``
    : `Answer it with \`orca dialog accept ${target}\` or \`orca dialog dismiss ${target}\``
}

/** An answer that names a dialog reaches only that one, never the page's next (BAD-2154). */
export function assertNamedDialogOpen(
  webContentsId: number,
  browserPageId: string,
  dialogId: string
): void {
  const open = getBrowserJavaScriptDialog(webContentsId)
  if (open?.dialogId === dialogId) {
    return
  }
  if (!open) {
    throw new BrowserError('browser_no_dialog', `Dialog ${dialogId} is no longer open on this page`)
  }
  throw new BrowserError(
    'browser_dialog_changed',
    `Dialog ${dialogId} is no longer open, so nothing was answered. Another JavaScript ${open.type} is open on this page: ${quoteDialogMessage(open)}. ${dialogAnswerHint(open, browserPageId)}.`,
    { dialogId: open.dialogId }
  )
}

// Commands block until the page's dialog closes, so agents must answer it first.
export function assertNoJavaScriptDialog(
  webContentsId: number,
  browserPageId: string,
  admit: (id: number) => void
): void {
  const open = getBrowserJavaScriptDialog(webContentsId)
  if (open) {
    // A host must not read a dialog on a page it may not drive.
    admit(webContentsId)
    throw new BrowserError(
      'browser_dialog_open',
      `A JavaScript ${open.type} is open on this page: ${quoteDialogMessage(open)}. ${dialogAnswerHint(open, browserPageId)}, then retry.`,
      { dialogId: open.dialogId }
    )
  }
}
