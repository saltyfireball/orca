// BAD-1478 (BAD-681's retry line in the phone's bot tree): a bot's worker row says which retry it is,
// why its worker ended and whether Orca waits, restarted it or gave up, in the desktop worker
// island's words (BAD-1394), in place of its note and branch. The worker goes through the tree
// schema the phone parses the host's answer with, then the real row, so the test fails if the row
// stops reading forkRetry.
import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotChatTreeReadSchema } from '../../../src/shared/bots/chat-tree/bot-chat-tree-schema'
import type { BotChatTreeWorker } from '../../../src/shared/bots/chat-tree/bot-chat-tree'
import { MobileBotWorkerRow } from './chat-tree/MobileBotWorkerRow'

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  useColorScheme: () => 'dark',
  useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
  AppState: {
    currentState: 'active',
    addEventListener: () => ({ remove: () => {} })
  },
  Appearance: {
    getColorScheme: () => 'dark',
    addChangeListener: () => ({ remove: () => {} })
  },
  AccessibilityInfo: {
    isReduceMotionEnabled: async () => false,
    addEventListener: () => ({ remove: () => {} })
  }
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
// The running dot spins with native Animated; a host element stands in.
vi.mock('../agents/presentation/AgentStateDot', () => ({
  AgentStateDot: 'AgentStateDot',
  WorkingRing: 'WorkingRing',
  AGENT_FAILURE_COLOR: 'red'
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)

const REASON = 'the provider returned an overloaded error'

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

function parsedWorker(forkRetry?: unknown): BotChatTreeWorker {
  const read = BotChatTreeReadSchema.parse({
    workspaceChats: {},
    chats: [
      {
        chatId: 'chat-1',
        title: 'Release notes',
        origin: 'home',
        live: 'idle',
        lastActiveAt: 1,
        unread: false,
        closed: false,
        running: [],
        runningTotal: 0,
        finished: [
          {
            key: 'worker:attempt-1',
            title: 'Port the importer',
            branch: 'port-importer',
            state: 'failed',
            startedAt: 1,
            settledAt: 2,
            dispatchId: 'attempt-1',
            ...(forkRetry ? { forkRetry } : {})
          }
        ],
        finishedTotal: 1,
        failedTotal: 1
      }
    ]
  })
  return read.chats[0].finished[0]
}

/** Every string the row renders. */
function rowText(worker: BotChatTreeWorker): string[] {
  act(() => {
    tree = create(
      createElement(MobileBotWorkerRow, {
        bot: { id: 'bot-1', name: 'Helper' },
        worker,
        onOpen: undefined
      })
    )
  })
  const texts: string[] = []
  const walk = (node: ReactTestInstance | string) => {
    if (typeof node === 'string') {
      texts.push(node)
      return
    }
    node.children.forEach(walk)
  }
  walk(tree!.root)
  return texts
}

describe("the retry line of a bot's worker in the phone's bot tree", () => {
  it('shows a waiting retry with its try, time and reason', () => {
    const dueAt = new Date(2026, 11, 5, 14, 5).toISOString()
    const time = new Date(dueAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    const texts = rowText(
      parsedWorker({ attempt: 1, reason: REASON, state: 'waiting', side: 'ended', dueAt })
    )
    expect(texts).toContain(`Retry 1 waits until ${time}: ${REASON}`)
    expect(texts).not.toContain('port-importer')
  })

  it('says Orca gave up on a worker', () => {
    expect(
      rowText(
        parsedWorker({
          attempt: 2,
          reason: REASON,
          state: 'gave-up',
          side: 'ended',
          detail: 'the limit was reached'
        })
      )
    ).toContain(`Gave up at retry 2 (the limit was reached): ${REASON}`)
  })

  it('keeps its branch, and no retry line, for a worker that never retried', () => {
    const texts = rowText(parsedWorker())
    expect(texts).toContain('port-importer')
    expect(texts.some((text) => text.includes('etry'))).toBe(false)
  })
})
