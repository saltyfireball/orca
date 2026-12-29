import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// BAD-2154: through the real dialog owner, RPC params, runtime command and agent command, an answer
// that names a dialog reaches only that dialog.

const passkey = vi.hoisted(() => ({ cancelled: 0 }))

vi.mock('electron', () => ({
  ipcMain: { on: vi.fn(), handle: vi.fn(), removeHandler: vi.fn(), removeAllListeners: vi.fn() },
  BrowserWindow: { fromWebContents: () => null },
  webContents: { fromId: () => null }
}))

vi.mock('../../browser/webauthn/browser-passkey-requests', async (original) => ({
  ...(await original<object>()),
  cancelBrowserPasskeyRequests: () => {
    passkey.cancelled += 1
    return true
  }
}))

import { AgentBrowserDialogCommands } from '../../browser/agent-browser/commands/agent-browser-dialog-commands'
import { assertNoJavaScriptDialog } from '../../browser/agent-browser/command-queue/agent-browser-dialog-errors'
import { browserScreencastDialogEvent } from '../../browser/cdp/screencast/browser-screencast-cdp-events'
import {
  getBrowserJavaScriptDialog,
  installBrowserJavaScriptDialogs
} from '../../browser/guest-lifecycle/prompts/browser-javascript-dialogs'
import { externalChromiumCommandArguments } from '../../orcad/browser-providers/chromium/external-chromium-command-arguments'
import { RuntimeBrowserDialogs } from '../../runtime/browser/commands/browser-dialogs'
import { DialogAccept, DialogDismiss } from '#shared/rpc-contract/browser/browser-params'

const PAGE = 'page-1'
let nextGuest = 9000

function openPage() {
  const id = (nextGuest += 1)
  const guest = Object.assign(new EventEmitter(), {
    id,
    isDestroyed: () => false,
    getURL: () => 'https://shop.example/'
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dialog owner reads only these members.
  installBrowserJavaScriptDialogs(guest as unknown as Electron.WebContents, () => null)
  const target = { webContentsId: id, browserPageId: PAGE, worktreeId: undefined }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dialog commands read only these members.
  const commands = new AgentBrowserDialogCommands({
    assertCommandAdmission: () => {},
    livePageUrls: () => ['https://shop.example/'],
    resolveCommandTarget: () => target
  } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime's dialog calls read only these members.
  const runtime = new RuntimeBrowserDialogs({
    resolveBrowserCommandTarget: async () => target,
    requireAgentBrowserBridge: () => commands
  } as never)
  const ask = (messageText: string) => {
    const answered = vi.fn()
    guest.emit(
      '-run-dialog',
      { dialogType: 'confirm', messageText, defaultPromptText: '' },
      answered
    )
    const dialogId = getBrowserJavaScriptDialog(id)?.dialogId ?? ''
    return { answered, dialogId }
  }
  return {
    id,
    ask,
    pageCloses: () => guest.emit('-cancel-dialogs'),
    accept: (params: object) => runtime.browserDialogAccept(DialogAccept.parse(params)),
    dismiss: (params: object) => runtime.browserDialogDismiss(DialogDismiss.parse(params))
  }
}

describe('an answer that names a page dialog', () => {
  beforeEach(() => {
    passkey.cancelled = 0
  })

  it('is refused once the page has closed that dialog and opened the next', async () => {
    const page = openPage()
    const first = page.ask('Save the draft?')
    page.pageCloses()
    const second = page.ask('Delete everything?')
    expect(second.dialogId).not.toBe(first.dialogId)

    for (const answer of [page.accept, page.dismiss]) {
      await expect(answer({ page: PAGE, dialogId: first.dialogId })).rejects.toMatchObject({
        code: 'browser_dialog_changed',
        message: expect.stringContaining(`"Delete everything?"`),
        data: { dialogId: second.dialogId }
      })
    }
    expect(second.answered).not.toHaveBeenCalled()

    await page.accept({ page: PAGE, dialogId: second.dialogId })
    expect(second.answered).toHaveBeenCalledWith(true, '')
  })

  it('does not cancel a passkey request when its dialog is gone', async () => {
    const page = openPage()
    const { dialogId } = page.ask('Leave?')
    page.pageCloses()
    await expect(page.dismiss({ page: PAGE, dialogId })).rejects.toMatchObject({
      code: 'browser_no_dialog'
    })
    expect(passkey.cancelled).toBe(0)
  })

  it('without an id answers the open dialog, or cancels the passkey request, as before', async () => {
    const page = openPage()
    const { answered } = page.ask('Leave?')
    await page.accept({ page: PAGE })
    expect(answered).toHaveBeenCalledWith(true, '')
    await page.dismiss({ page: PAGE })
    expect(passkey.cancelled).toBe(1)
  })

  it('is given its id by the refused command and the stream event', () => {
    const page = openPage()
    const { dialogId } = page.ask('Leave?')
    expect(() => assertNoJavaScriptDialog(page.id, PAGE, () => {})).toThrow(
      `orca dialog accept --page ${PAGE} --dialog-id ${dialogId}`
    )
    const open = getBrowserJavaScriptDialog(page.id)
    expect(open && browserScreencastDialogEvent(open)).toMatchObject({ dialogId })
  })

  it('is refused by an external Chromium, whose dialogs have no id', () => {
    expect(() =>
      externalChromiumCommandArguments('browserDialogAccept', { dialogId: 'abc' })
    ).toThrow('Dialog abc is not open')
    expect(externalChromiumCommandArguments('browserDialogAccept', {})).toEqual([
      'dialog',
      'accept'
    ])
  })
})
