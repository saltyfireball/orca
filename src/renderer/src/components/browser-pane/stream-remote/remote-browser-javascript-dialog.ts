import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  BrowserJavaScriptDialog,
  BrowserJavaScriptDialogAnswer,
  BrowserJavaScriptDialogPrompt
} from '../../../../../shared/browser/prompts/browser-javascript-dialog'
import type { BrowserScreencastDialogResult } from '../../../../../shared/browser/runtime/runtime-browser-contracts'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import {
  isPermanentRemoteBrowserStreamFailure,
  isRemoteBrowserPageMissingError
} from './stream/remote-browser-stream-errors'
import type { RemoteBrowserRpcCall } from './remote-browser-page-session'

export type RemoteBrowserJavaScriptDialogAsk = (
  dialog: BrowserJavaScriptDialogPrompt,
  signal: AbortSignal
) => Promise<BrowserJavaScriptDialogAnswer | null>

export type RemoteBrowserDialogPage = {
  target: RuntimeClientTarget
  worktree: string
  pageId: string
}

function toJavaScriptDialog(event: BrowserScreencastDialogResult): BrowserJavaScriptDialog | null {
  const type = event.dialogType
  // The host holds only these; asking about any other kind would offer an answer it refuses.
  if (type !== 'alert' && type !== 'confirm' && type !== 'prompt') {
    return null
  }
  return { type, message: event.message, defaultPromptText: event.defaultPromptText ?? '' }
}

/** Asks the person about the streamed page's open dialog and answers it on the host. */
export class RemoteBrowserJavaScriptDialog {
  private open: AbortController | null = null
  private openId: string | undefined

  constructor(
    private readonly deps: {
      askJavaScriptDialog: RemoteBrowserJavaScriptDialogAsk
      callRpc: RemoteBrowserRpcCall
    }
  ) {}

  show(event: BrowserScreencastDialogResult, page: RemoteBrowserDialogPage): void {
    const dialog = toJavaScriptDialog(event)
    // The host repeats the dialog it still holds when a turned-away nested one closes.
    if (!dialog || (this.open && this.openId === event.dialogId)) {
      return
    }
    // Another id is another dialog: the open question's answer must not be given to it.
    this.close()
    const open = new AbortController()
    this.open = open
    this.openId = event.dialogId
    // Older hosts report no frame origin, so the title can't name one.
    void this.askAndAnswer(
      { ...dialog, origin: event.origin ?? null, dialogId: event.dialogId },
      page,
      open.signal
    ).catch(() => {
      if (this.open === open) {
        this.close()
      }
    })
  }

  /** The host closed it (answered here, by an agent or a phone, or by the page), or the stream ended. */
  close(): void {
    this.open?.abort()
    this.open = null
    this.openId = undefined
  }

  private async askAndAnswer(
    dialog: BrowserJavaScriptDialogPrompt,
    page: RemoteBrowserDialogPage,
    signal: AbortSignal
  ): Promise<void> {
    while (!signal.aborted) {
      const answer = await this.deps.askJavaScriptDialog(dialog, signal)
      if (signal.aborted) {
        return
      }
      try {
        await this.answerOnHost(page, dialog.dialogId, answer, signal)
        return
      } catch (error) {
        if (signal.aborted) {
          return
        }
        if (
          isRemoteBrowserPageMissingError(error) ||
          isPermanentRemoteBrowserStreamFailure(error) ||
          (error instanceof RuntimeRpcCallError &&
            (error.code === 'browser_no_dialog' || error.code === 'browser_dialog_changed'))
        ) {
          this.close()
          return
        }
        // Ask again instead of resending: the host may already have applied this answer.
        if (dialog.type === 'prompt' && answer?.accept) {
          dialog = { ...dialog, defaultPromptText: answer.promptText }
        }
      }
    }
  }

  private answerOnHost(
    { target, worktree, pageId }: RemoteBrowserDialogPage,
    dialogId: string | undefined,
    answer: BrowserJavaScriptDialogAnswer | null,
    // Closing it elsewhere first must not let this answer reach the page's next dialog.
    signal: AbortSignal
  ): Promise<unknown> {
    const params = { worktree, page: pageId, ...(dialogId ? { dialogId } : {}) }
    const options = { timeoutMs: 15_000, suppressFeatureInteraction: true, signal }
    return answer?.accept
      ? this.deps.callRpc(
          target,
          'browser.dialogAccept',
          { ...params, text: answer.promptText },
          options
        )
      : this.deps.callRpc(target, 'browser.dialogDismiss', params, options)
  }
}
