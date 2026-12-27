// @vitest-environment happy-dom
// BAD-2096: a click or Enter meant for something else does not answer an approval that just
// appeared by itself. Through the real chat surface, prompt card, worker stack and room dock.
import { act, createRef, useRef } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { StructuredPromptItem } from '../../../../shared/agent-session/view/structured-agent-session-message-projection'
import type { OrchestrationWorkerApprovalEntry } from '../../../../shared/orchestration/orchestration-crew'
import { NativeChatSurface } from '../../components/native-chat/NativeChatSurface'
import { useNativeChatSurface } from '../../components/native-chat/use-native-chat-surface'
import { NativeChatStructuredPromptCard } from '../../components/native-chat/prompts/NativeChatStructuredPromptCard'
import { NativeChatWorkerApprovalStack } from '../../components/native-chat/worker-approvals/NativeChatWorkerApprovals'
import { PairedServerAskCardView } from '../../components/native-chat/paired-server-asks/NativeChatPairedServerAskStack'
import { BotGroupApprovalDock } from '../../components/bots/groups/BotGroupApprovalDock'
import type { BotGroupSession } from '../../components/bots/groups/BotGroupSessionReader'
import {
  selectBotLinkPrompt,
  useBotLinkItemTarget
} from '../../lib/agent-session/open/bot-link-item-target'

const rpc = vi.hoisted((): { answers: unknown[] } => ({ answers: [] }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, _method: string, params: unknown) => {
    rpc.answers.push(params)
  }
}))

const DELAY = 500

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      disconnect(): void {}
      unobserve(): void {}
    }
  )
  rpc.answers.length = 0
  useBotLinkItemTarget.setState({ target: null, prompt: null })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const pass = (ms: number): void =>
  act(() => {
    vi.advanceTimersByTime(ms)
  })

function Chat({
  chat = 'chat-1',
  isVisible = true,
  loaded = true,
  children
}: {
  chat?: string
  isVisible?: boolean
  loaded?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const composerRef = useRef(null)
  const surface = useNativeChatSurface({
    tabId: 'tab-1',
    sessionId: chat,
    composerRef,
    transcriptRef: useRef(null),
    fileLinkContext: null,
    isVisible,
    isFocusedGroup: true,
    composerReady: true,
    promptsLoaded: loaded,
    conversationShown: true
  })
  return (
    <NativeChatSurface surface={surface} working={false}>
      {children}
    </NativeChatSurface>
  )
}

const approval = (itemId: string): StructuredPromptItem => ({
  itemId,
  sequence: 2,
  revision: 1,
  observedAt: 1000,
  body: {
    kind: 'approval',
    title: 'Run shell command',
    detail: `make ${itemId}`,
    options: [
      { id: 'allow', label: 'Allow' },
      { id: 'deny', label: 'Deny' }
    ],
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  }
})

const respond = vi.fn(async () => null)
const cancel = vi.fn()
beforeEach(() => {
  respond.mockClear()
  cancel.mockClear()
})

const promptCard = (prompt: StructuredPromptItem | null): React.JSX.Element => (
  <NativeChatStructuredPromptCard
    key={prompt ? `${prompt.itemId}:${prompt.revision}` : undefined}
    prompt={prompt}
    promptResponse={{ respond, holds: () => false }}
    onCancel={cancel}
    shouldFocus
    answerInputRef={createRef<HTMLTextAreaElement>()}
  />
)

const button = (name: string | RegExp): HTMLButtonElement => screen.getByRole('button', { name })

/** A real key press: the browser clicks the focused button unless the keydown was prevented. */
function pressEnter(target: Element): void {
  if (fireEvent.keyDown(target, { key: 'Enter' })) {
    fireEvent.click(target)
  }
}

/** The chat is on screen with no prompt, then the agent asks. */
function promptArrives(): ReturnType<typeof render> {
  const view = render(<Chat>{promptCard(null)}</Chat>)
  pass(DELAY)
  view.rerender(<Chat>{promptCard(approval('a'))}</Chat>)
  return view
}

it('ignores a click, Enter and Cancel on a card that just appeared, then answers as usual', () => {
  promptArrives()
  const allow = button('Allow')
  expect(document.activeElement).toBe(allow)
  pass(DELAY - 1)
  expect(allow.getAttribute('aria-disabled')).toBe('true')
  expect(allow.disabled).toBe(false)
  fireEvent.pointerDown(allow)
  fireEvent.click(allow)
  pressEnter(allow)
  fireEvent.click(button('Cancel'))
  expect(respond).not.toHaveBeenCalled()
  expect(cancel).not.toHaveBeenCalled()

  pass(1)
  expect(button('Allow')).toBe(allow)
  expect(document.activeElement).toBe(allow)
  expect(allow.hasAttribute('aria-disabled')).toBe(false)
  pressEnter(allow)
  expect(respond).toHaveBeenCalledWith(approval('a'), { kind: 'option', optionId: 'allow' })
  fireEvent.pointerDown(button('Deny'))
  fireEvent.click(button('Deny'))
  // A screen reader's activation is a click with no press before it.
  fireEvent.click(button('Cancel'))
  expect(respond).toHaveBeenCalledTimes(2)
  expect(cancel).toHaveBeenCalledTimes(1)
})

it('drops a press begun within the delay and let go after it', () => {
  promptArrives()
  fireEvent.pointerDown(button('Allow'))
  pass(DELAY)
  fireEvent.click(button('Allow'))
  expect(respond).not.toHaveBeenCalled()
  fireEvent.click(button('Allow'))
  expect(respond).toHaveBeenCalledTimes(1)
})

it('holds the next request that takes the place of an answered one', () => {
  const view = promptArrives()
  pass(DELAY)
  view.rerender(<Chat>{promptCard(approval('b'))}</Chat>)
  fireEvent.click(button('Allow'))
  expect(respond).not.toHaveBeenCalled()
})

it('answers at once on a card met by opening, loading, showing or switching to its chat', () => {
  const answersAtOnce = (): void => {
    fireEvent.click(button('Allow'))
    expect(respond).toHaveBeenCalledTimes(1)
    respond.mockClear()
  }
  const view = render(<Chat>{promptCard(approval('a'))}</Chat>)
  answersAtOnce()
  view.rerender(<Chat chat="chat-2">{promptCard(approval('b'))}</Chat>)
  answersAtOnce()
  pass(DELAY)
  view.rerender(<Chat chat="chat-3">{promptCard(approval('c'))}</Chat>)
  answersAtOnce()
  view.rerender(
    <Chat chat="chat-4" loaded={false}>
      {promptCard(null)}
    </Chat>
  )
  pass(5_000)
  view.rerender(<Chat chat="chat-4">{promptCard(approval('d'))}</Chat>)
  answersAtOnce()
  view.rerender(
    <Chat chat="chat-4" isVisible={false}>
      {promptCard(approval('e'))}
    </Chat>
  )
  pass(5_000)
  view.rerender(<Chat chat="chat-4">{promptCard(approval('e'))}</Chat>)
  answersAtOnce()
})

it('answers at once on the request a Needs you Open brings up', () => {
  promptArrives()
  act(() => selectBotLinkPrompt('chat-1', 'a'))
  fireEvent.click(button('Allow'))
  expect(respond).toHaveBeenCalledTimes(1)
})

const workerAsk = (id: string, at: string): OrchestrationWorkerApprovalEntry => ({
  at,
  approval: {
    v: 1,
    approvalId: id,
    state: 'open',
    worker: { handle: `term-${id}`, dispatchId: `dispatch-${id}`, taskId: `task-${id}` },
    summary: { title: `Run ${id}?`, tool: 'Bash', detail: `make ${id}`, reason: null },
    allowedActions: ['allow', 'deny']
  },
  worker: {
    partyKey: id,
    role: 'worker',
    label: `Worker ${id}`,
    agentKind: 'claude',
    status: 'working'
  }
})

it('holds a worker request that appears, and not one the person opens with Show', () => {
  const stack = (approvals: OrchestrationWorkerApprovalEntry[]): React.JSX.Element => (
    <Chat>
      <NativeChatWorkerApprovalStack approvals={approvals} target={{ kind: 'local' }} />
    </Chat>
  )
  const older = workerAsk('older', '2026-01-01T00:00:00.000Z')
  const newer = workerAsk('newer', '2026-01-01T00:01:00.000Z')
  const view = render(stack([]))
  pass(DELAY)
  view.rerender(stack([older, newer]))
  expect(screen.getByText('make newer')).toBeTruthy()
  fireEvent.click(button('Allow'))
  expect(rpc.answers).toEqual([])
  fireEvent.click(button('Show Worker older question'))
  expect(screen.getByText('make older')).toBeTruthy()
  fireEvent.click(button('Allow'))
  expect(rpc.answers).toEqual([{ dispatch: 'dispatch-older', prompt: 'older', decision: 'allow' }])
})

it.each(['server_access', undefined] as const)(
  "holds a paired server's ask that appears (%s)",
  (kind) => {
    const decided = vi.fn()
    const ask = (
      <PairedServerAskCardView
        card={{
          messageId: 'message-1',
          environmentId: 'server-1',
          serverName: 'Build box',
          botId: 'bot-a',
          botName: 'Ada',
          botChatSessionId: 'session-a',
          rootSession: '',
          from: { label: 'Build box', sender: null },
          subject: '',
          body: '',
          createdAt: '2026-01-01T00:00:00.000Z',
          kind
        }}
        botName="Ada"
        submitting={undefined}
        onDecide={decided}
      />
    )
    const view = render(<Chat>{null}</Chat>)
    pass(DELAY)
    view.rerender(<Chat>{ask}</Chat>)
    expect(button('Allow once').getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(button('Allow once'))
    expect(decided).not.toHaveBeenCalled()
    pass(DELAY)
    fireEvent.click(button('Allow once'))
    expect(decided).toHaveBeenCalledWith('once')
  }
)

it("holds a room member's request that appears, and not one an Open picks", () => {
  const session = (id: string): BotGroupSession =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what the dock reads of a member's session.
    ({ prompts: [approval(id)], asyncQuestion: null, respond, cancel, turnId: null }) as never
  const members = [
    { botId: 'bot-a', sessionId: 'session-a' },
    { botId: 'bot-b', sessionId: 'session-b' }
  ]
  const room = (sessions: [string, BotGroupSession][]): React.JSX.Element => (
    <Chat>
      <BotGroupApprovalDock
        group={{ members, replyMode: { kind: 'mentions' } }}
        messages={[]}
        sessions={new Map(sessions)}
        bots={[]}
        post={async () => null}
        isPosting={false}
        onError={() => {}}
      />
    </Chat>
  )
  const view = render(room([]))
  pass(DELAY)
  view.rerender(
    room([
      ['session-a', session('a')],
      ['session-b', session('b')]
    ])
  )
  fireEvent.click(button('Allow'))
  expect(respond).not.toHaveBeenCalled()
  act(() => selectBotLinkPrompt('session-b'))
  expect(screen.getByText('make b')).toBeTruthy()
  fireEvent.click(button('Allow'))
  expect(respond).toHaveBeenCalledTimes(1)
  // The request that follows it came by itself.
  view.rerender(
    room([
      ['session-a', session('a')],
      ['session-b', session('b2')]
    ])
  )
  fireEvent.click(button('Allow'))
  expect(respond).toHaveBeenCalledTimes(1)
})
