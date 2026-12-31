// BAD-2021: past the reset, the phone's usage-limit card names the host's next try of a refused
// automatic continue (the host's retryAt), through the real hook and status feed. A host that sends
// no retryAt, or one the phone does not understand, shows the card as before.
import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureWords } from '../../../../../../src/shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalRenderItem } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionLatestTurn } from '../../../../../../src/shared/agent-session/agent-session-wire'
import type { NativeChatTextBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import { mountFixture } from '../../../../test-support/mount-fixture'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../../../transport/rpc/rpc-wire-types'
import { mobileStructuredSessionStatusFeed } from '../../agent-session/mobile-structured-session-status-feed'
import { useMobileNativeChatUsageLimit } from '../../status/use-mobile-native-chat-usage-limit'
import { MobileNativeChatNoticeContext } from './mobile-native-chat-notice-context'
import { MobileNativeChatUsageLimitCard } from './MobileNativeChatUsageLimitStatus'
import { nativeChatUsageLimitClock } from './native-chat-usage-limit-copy'

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  ActivityIndicator: 'ActivityIndicator',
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
vi.mock('react-native-reanimated', async () =>
  (await import('../../../../fork/phone-compat/phone-compat-expo')).phoneCompatReanimated()
)
vi.mock('expo-modules-core', async () =>
  (await import('../../../../fork/phone-compat/phone-compat-expo')).phoneCompatExpo()
)
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
// Native controls; host elements with their props stand in.
vi.mock('../../../../components/list/ListGroup', () => ({
  ListGroup: 'ListGroup',
  ListRow: 'ListRow'
}))
// The card's morph and buttons animate through reanimated; plain hosts stand in.
vi.mock('../../../../components/motion/css-transition', () => ({
  cssTransition: () => ({}),
  MotionView: 'MotionView'
}))
vi.mock('../../../../components/motion/AutoHeight', () => ({ AutoHeight: 'AutoHeight' }))
// The details sheet's drawer is native (reanimated); its groups draw in place.
vi.mock('../kit/MobileNativeChatDetailsSheet', () => ({
  MobileNativeChatDetailsSheet: ({ children }: { children: unknown }) => children,
  MobileNativeChatSheetGroups: ({ children }: { children: unknown }) => children,
  useMobileNativeChatDetailsSheet: () => ({ show: () => {}, close: () => {} })
}))
vi.mock('../../../../components/controls/MobileSwitch', () => ({ MobileSwitch: 'MobileSwitch' }))

const TURN = 'turn-1'
const SESSION = 'sess-1'
const NOW = Date.UTC(2026, 5, 3, 15, 0, 0)
const RESET = NOW - 60_000
const RETRY = NOW + 2 * 60_000
const LOCALE = 'en-US'

const fact = { kind: 'usageLimitReached', usageLimit: { window: 'session', resetsAt: RESET } }
const words = agentSessionFailureWords(fact as never, { surface: 'row', agentName: 'Claude' })
const items: AgentJournalRenderItem[] = [
  {
    itemId: 'usage-limit',
    revision: 1,
    sequence: 10,
    observedAt: RESET - 60_000,
    turnScope: { kind: 'turn', turnItemId: TURN },
    body: { kind: 'status', tone: 'warning', ...words }
  }
]
const latestTurn: AgentSessionLatestTurn = {
  itemId: TURN,
  observedAt: RESET - 120_000,
  turn: {
    turnId: 'provider-turn',
    state: 'completed',
    outcome: 'failure',
    completedAt: RESET - 60_000
  }
}
const notice = {
  type: 'text',
  text: words.text,
  failure: fact,
  usageLimitTurnItemId: TURN
} as unknown as NativeChatTextBlock

let tree: ReactTestRenderer | null = null
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
  vi.useRealTimers()
})

/** A connected host whose status feed publishes `usageLimitContinue` for the chat. */
function host(usageLimitContinue: Record<string, unknown>): RpcClient {
  const client = mountFixture<RpcClient>({
    sendRequest: () =>
      Promise.resolve({ ok: true, result: { canSwitchAccount: false } } as unknown as RpcResponse),
    subscribe: (method: string, _params: unknown, onEvent: (frame: unknown) => void) => {
      if (method === 'agentSession.subscribeStatus') {
        onEvent({
          type: 'snapshot',
          sessions: [
            {
              sessionId: SESSION,
              workspaceId: 'wt-1',
              agent: 'claude',
              status: null,
              usageLimitContinue
            }
          ]
        })
      }
      return () => {}
    },
    getState: () => 'connected',
    onStateChange: () => () => {},
    getLastConnectedAt: () => 0
  })
  return client
}

function Chat({ client }: { client: RpcClient }) {
  const usageLimit = useMobileNativeChatUsageLimit(
    {
      client,
      sessionId: SESSION,
      enabled: true,
      connected: true,
      hostSupport: { statusFeed: true, usageLimitAutoContinue: true } as never
    },
    { items, submissions: [], latestTurn },
    { busy: false, send: (async () => ({ ok: true })) as never }
  )
  return createElement(
    MobileNativeChatNoticeContext.Provider,
    { value: { hostName: null, usageLimit } },
    createElement(MobileNativeChatUsageLimitCard, { notice, fontScale: 1 })
  )
}

async function render(usageLimitContinue: Record<string, unknown>) {
  const client = host(usageLimitContinue)
  // The feed opens on its first listener, as a chat screen's other readers open it.
  mobileStructuredSessionStatusFeed(client).subscribe(() => {})
  await act(async () => {
    tree = create(createElement(Chat, { client }))
  })
  // The options answer draws the card's actions.
  await act(async () => {
    await Promise.resolve()
  })
}

function texts(): string[] {
  const out: string[] = []
  const walk = (node: ReactTestInstance | string) => {
    if (typeof node === 'string') {
      out.push(node)
      return
    }
    node.children.forEach(walk)
  }
  walk(tree!.root)
  return out
}

function switchTitle(): string | undefined {
  const row = tree!.root.findAllByType('ListRow' as never)[0]
  return row?.props.title
}

const published = { turnItemId: TURN, resetsAt: RESET, state: 'scheduled' }

describe("the phone's usage-limit card after a refused automatic continue", () => {
  it("names the host's next try while it is ahead, then says Reset once it passed", async () => {
    await render({ ...published, retryAt: RETRY })
    const time = nativeChatUsageLimitClock(RETRY, LOCALE)
    expect(texts()).toContain(`Retries ${time}`)
    expect(switchTitle()).toBe(`Continue at ${time}`)

    await act(async () => {
      vi.advanceTimersByTime(RETRY - NOW + 1)
    })
    expect(texts()).toContain('Reset')
    expect(texts().some((text) => text.startsWith('Retries'))).toBe(false)
    expect(switchTitle()).toBe('Auto-continue')
  })

  it('shows Reset as before for a host that sends no retry time', async () => {
    await render(published)
    expect(texts()).toContain('Reset')
    expect(texts().some((text) => text.startsWith('Retries'))).toBe(false)
    expect(switchTitle()).toBe('Auto-continue')
  })

  it('shows Reset for a retry time it does not understand', async () => {
    await render({ ...published, retryAt: 'soon' })
    expect(texts()).toContain('Reset')
    expect(texts().some((text) => text.startsWith('Retries'))).toBe(false)
  })

  it('names no retry once the host gave up', async () => {
    await render({ ...published, state: 'failed', retryAt: RETRY })
    expect(texts().some((text) => text.startsWith('Retries'))).toBe(false)
  })
})
