// @vitest-environment happy-dom
// BAD-2364 (FORK.md): Mark as done on the phone names the automations the chat leaves running, through the
// real thread actions, thread writes and RPC readers. Only the computer's answers are stood in.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { AgentListRow } from '../../agents/agent-list-rows'
import { rowThreadSubject } from '../../agents/threads/thread-subject'
import type { ThreadHandlers } from '../../agents/threads/thread-row-actions'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('../../components/sheets/ConfirmModal', () => ({ ConfirmModal: () => null }))
vi.mock('../../agents/threads/ThreadSnoozeSheet', () => ({ ThreadSnoozeSheet: () => null }))
vi.mock('../../components/feedback/fail-toast', () => ({
  failToast: (show: (message: string) => void, message: string) => show(message)
}))
vi.mock('../../agents/threads/reopen-thread', () => ({
  forgetReopenedThread: () => () => {},
  reopenThread: vi.fn()
}))

import { useThreadActions } from '../../agents/threads/use-thread-actions'
import { useThreadWrites } from '../../agents/threads/use-thread-writes'

const CHAT = 'chat-1'
const automation = (name: string, more: object = {}) => ({
  id: name,
  name,
  enabled: true,
  workspaceMode: 'new_per_run',
  workspaceId: null,
  forkMaker: { kind: 'agent', session: CHAT },
  ...more
})

let tree: ReactTestRenderer | null = null
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
  vi.useRealTimers()
})

/** What the phone says after Mark as done on the thread in `paneKey`. */
async function markDone(list: () => object, paneKey = chatPaneKey(CHAT)) {
  const asked: string[] = []
  const answer = (method: string) =>
    method === 'automation.list' ? list() : { ok: true, result: { change: 'change-1' } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the thread actions call only these three.
  const client = {
    sendRequest: async (method: string) => {
      asked.push(method)
      return { id: '1', _meta: { runtimeId: 'r' }, ...(await answer(method)) }
    },
    getState: () => 'connected',
    onStateChange: () => () => {}
  } as unknown as RpcClient
  const said: string[] = []
  const say = (message: string) => void said.push(message)
  const clients = [{ hostId: 'host-1', client }]
  const read = async () => {}
  let handlers: ThreadHandlers | undefined
  function Screen() {
    const { change } = useThreadWrites(clients, read)
    handlers = useThreadActions(clients, change, say).handlers
    return null
  }
  act(() => {
    tree = create(createElement(Screen))
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the subject reads only these fields.
  const row = {
    hostId: 'host-1',
    title: 'Fix login',
    dotState: 'done',
    entry: { agent: { paneKey } },
    thread: { id: 'thread-1', state: 'open', running: false }
  } as unknown as AgentListRow
  await act(async () => {
    handlers?.onDone(rowThreadSubject(row)!)
    await vi.advanceTimersByTimeAsync(5_000)
  })
  return { said, asked }
}

const lists = (automations: unknown) => () => ({ ok: true, result: { automations } })

it('names the automations the chat leaves running', async () => {
  const { said } = await markDone(
    lists([
      automation('Nightly check'),
      automation('Off', { enabled: false }),
      automation('One wait', { once: { by: 1 } }),
      automation('Other chat', { forkMaker: { kind: 'agent', session: 'chat-2' } }),
      automation('Runs in it', {
        forkMaker: { kind: 'owner' },
        bot: { botId: 'b', chat: { sessionId: CHAT } }
      })
    ])
  )
  expect(said).toEqual([
    'Marked as done\nThis thread\'s automations keep running: "Nightly check", "Runs in it"'
  ])
})

it.each([
  ['none is left', lists([automation('Other chat', { forkMaker: { kind: 'owner' } })])],
  ['the host names no makers', lists([automation('Old', { forkMaker: undefined })])],
  [
    'the host refuses the list',
    () => ({ ok: false, error: { code: 'method_not_found', message: '' } })
  ],
  ['the host answers something else', lists('nothing')],
  ['the host never answers', () => new Promise(() => {})]
])('says only that it is done when %s', async (_name, list) => {
  const { said, asked } = await markDone(list)
  expect(asked).toContain('automation.list')
  expect(said).toEqual(['Marked as done'])
})

it('keeps the good rows of a list with a broken one', async () => {
  const { said } = await markDone(
    lists([null, { id: 7 }, automation('Odd', { forkMaker: 'x' }), automation('Nightly check')])
  )
  expect(said).toEqual(['Marked as done\nThis thread\'s automations keep running: "Nightly check"'])
})

it("asks nothing for a terminal's agent, as the desktop", async () => {
  const pane = 'tab-1:11111111-1111-4111-8111-111111111111'
  const { said, asked } = await markDone(lists([automation('Nightly check')]), pane)
  expect(asked).toEqual(['threads.change'])
  expect(said).toEqual(['Marked as done'])
})
