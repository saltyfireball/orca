// BAD-2154: the phone answers the page dialog its card shows, never the page's next one. Through the
// real stream events, card state and command hook.
import { createElement, type SetStateAction } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { useMobileBrowserCommands } from '../../browser/page-interaction/use-mobile-browser-commands'
import { useMobileBrowserRequest } from '../../browser/page-interaction/use-mobile-browser-request'
import {
  handleBrowserScreencastEvent,
  type BrowserDialogState,
  type ScreencastEvent
} from '../../browser/screencast/mobile-browser-stream-events'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

const noop = () => {}

function phonePage() {
  const sent: { method: string; params: unknown }[] = []
  let dialog: BrowserDialogState | null = null
  const setDialog = (next: SetStateAction<BrowserDialogState | null>) => {
    dialog = typeof next === 'function' ? next(dialog) : next
  }
  let commands!: ReturnType<typeof useMobileBrowserCommands>
  const client = {
    sendRequest: async (method: string, params: unknown) => {
      sent.push({ method, params })
      return { ok: true, result: {} }
    }
  }
  function Page() {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hooks read only these members when a dialog is answered.
    const { pageParams, sendBrowserRequest } = useMobileBrowserRequest({
      busyRef: { current: false },
      client,
      connected: true,
      onToast: noop,
      pageId: 'page-1',
      setBusy: noop,
      setError: noop,
      worktreeId: 'wt-1'
    } as never)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    commands = useMobileBrowserCommands({
      client,
      frameMetadataRef: { current: null },
      layoutRef: { current: null },
      onToast: noop,
      pageParams,
      sendBrowserRequest,
      setDialog,
      setError: noop,
      zoomRef: { current: { scale: 1, offsetX: 0, offsetY: 0 } }
    } as never)
    return null
  }
  return {
    sent,
    Page,
    commands: () => commands,
    dialog: () => dialog,
    event: (event: ScreencastEvent) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a dialog event reads only these.
      handleBrowserScreencastEvent({
        event,
        setDialog,
        clearStartupTimer: noop,
        setStreamStopped: noop
      } as never)
  }
}

it('sends back the id of the dialog on the card, and none to an older host', async () => {
  const page = phonePage()
  let root!: ReactTestRenderer
  await act(async () => {
    root = create(createElement(page.Page))
  })
  try {
    page.event({ type: 'dialog', dialogType: 'confirm', message: 'Sure?', dialogId: 'first' })
    const first = page.dialog()
    page.event({ type: 'dialog', dialogType: 'confirm', message: 'Sure?', dialogId: 'second' })
    // The same words with another id are another question.
    expect(page.dialog()?.occurrence).not.toBe(first?.occurrence)

    await act(async () => {
      await page.commands().sendDialogCommand('browser.dialogAccept', page.dialog()?.dialogId)
      await page.commands().sendDialogCommand('browser.dialogDismiss', page.dialog()?.dialogId)
    })
    page.event({ type: 'dialogClosed' })
    page.event({ type: 'dialog', dialogType: 'confirm', message: 'Sure?' })
    await act(async () => {
      await page.commands().sendDialogCommand('browser.dialogDismiss', page.dialog()?.dialogId)
    })
    const target = { worktree: 'id:wt-1', page: 'page-1' }
    expect(page.sent).toEqual([
      { method: 'browser.dialogAccept', params: { ...target, dialogId: 'second' } },
      { method: 'browser.dialogDismiss', params: { ...target, dialogId: 'second' } },
      { method: 'browser.dialogDismiss', params: target }
    ])
  } finally {
    act(() => root.unmount())
  }
})
