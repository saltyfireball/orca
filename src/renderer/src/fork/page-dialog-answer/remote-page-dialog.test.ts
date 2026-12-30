import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  createHarness,
  openStreamAndConfirmReady,
  settle
} from '@/components/browser-pane/stream-remote/stream/remote-browser-stream-lifecycle-test-harness'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'

// BAD-2154: the remote view of a page answers the dialog it showed, never the page's next one.
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('sends the id of the dialog the person answered, and asks anew for the next', async () => {
  const harness = createHarness()
  const close = await openStreamAndConfirmReady(harness)
  try {
    const stream = harness.streams[0]
    stream.emitDialog('confirm', 'Save?', 'first')
    // The close of the first got lost: another id is another question.
    stream.emitDialog('confirm', 'Save?', 'second')
    expect(harness.dialogAsks.map(({ signal }) => signal.aborted)).toEqual([true, false])

    const reply = harness.holdNextDialogAnswer()
    harness.dialogAsks[1].answer({ accept: true, promptText: '' })
    await settle()
    expect(harness.rpcParams('browser.dialogAccept')).toMatchObject({ dialogId: 'second' })

    reply.fail(
      new RuntimeRpcCallError({
        id: '1',
        ok: false,
        error: { code: 'browser_dialog_changed', message: 'Dialog second is no longer open' },
        _meta: { runtimeId: 'r' }
      })
    )
    await settle()
    expect(harness.dialogAsks).toHaveLength(2)
  } finally {
    close()
  }
})

it('sends no id to an older host that names none', async () => {
  const harness = createHarness()
  const close = await openStreamAndConfirmReady(harness)
  try {
    harness.streams[0].emitDialog('confirm', 'Save?')
    harness.dialogAsks[0].answer({ accept: false, promptText: '' })
    await settle()
    expect(harness.rpcParams('browser.dialogDismiss')).toEqual({
      worktree: 'worktree:wt-1',
      page: 'page-1'
    })
  } finally {
    close()
  }
})
