// BAD-1444 (BAD-681's retry line on the phone): a coordinator chat's running sheet shows a worker's
// automatic retry in the desktop worker island's words (BAD-1394), from the same forkRetry the host
// sends on each dock row. The rows go through the snapshot schema the phone parses, then the real
// running sheet (upstream's live rail, v1.4.314, which replaced the worker dock), so the test fails
// if the sheet stops reading forkRetry.
import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  WorkerDockSnapshot,
  type WorkerDockEntry
} from '../../../../../../src/shared/orchestration/dock/worker-dock'
import { MobileNativeChatRunningSheet } from './MobileNativeChatRunningSheet'

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  ScrollView: 'ScrollView',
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
// The sheet's animated drawer is native; here it shows its rows while open.
vi.mock('../../../../components/bottom-drawer/BottomDrawer', () => ({
  BottomDrawer: ({ visible, children }: { visible: boolean; children: unknown }) =>
    visible ? createElement('Drawer', null, children as never) : null
}))
// The approval card's module only lends the row its opener; its own native chain stays out.
// The running dot spins with native Animated; a host element stands in.
vi.mock('../../../../agents/presentation/AgentStateDot', () => ({
  AgentStateDot: 'AgentStateDot',
  WorkingRing: 'WorkingRing',
  AGENT_FAILURE_COLOR: 'red'
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

function row(
  state: WorkerDockEntry['state'],
  forkRetry?: WorkerDockEntry['forkRetry']
): Record<string, unknown> {
  return {
    kind: 'worker',
    id: 'home/source/worker/attempt-1',
    dispatchId: 'attempt-1',
    source: 'source',
    name: 'Importer',
    title: 'Port the importer',
    agent: 'claude',
    model: null,
    state,
    changedAt: null,
    startedAt: null,
    reason: state === 'failed' ? 'the worker process exited' : null,
    settlement: state === 'failed' ? 'failure-1' : null,
    resultId: null,
    stoppable: state === 'running',
    ownerActionsAvailable: true,
    ...(forkRetry ? { forkRetry } : {})
  }
}

/** Every string the open sheet renders, from the row as the host sends it in a dock snapshot. */
function sheetText(
  state: WorkerDockEntry['state'],
  forkRetry?: WorkerDockEntry['forkRetry']
): string[] {
  const snapshot = WorkerDockSnapshot.parse({
    revision: 1,
    expired: false,
    identities: [],
    rows: [row(state, forkRetry)],
    anchor: null
  })
  act(() => {
    tree = create(
      createElement(MobileNativeChatRunningSheet, {
        visible: true,
        onAfterClose: () => {},
        now: 0,
        hostNow: 0,
        content: {
          onClose: () => {},
          work: {
            workflows: [],
            tasks: [],
            finished: [],
            unlisted: false,
            workers: snapshot.rows,
            plan: null
          },
          stoppingTasks: new Set<string>(),
          stoppingAll: false,
          onStopTask: () => {},
          offersStopAll: false,
          supportsTaskStop: false,
          onOpenWorker: null
        }
      })
    )
  })
  const drawer = tree!.root.findByType('Drawer' as never)
  const texts: string[] = []
  const walk = (node: ReactTestInstance | string) => {
    if (typeof node === 'string') {
      texts.push(node)
      return
    }
    node.children.forEach(walk)
  }
  walk(drawer)
  return texts
}

describe("the retry line on the phone's running sheet", () => {
  it('shows a waiting retry with its try, time and reason', () => {
    const retry = {
      attempt: 2,
      reason: 'the worker process exited',
      state: 'waiting' as const,
      side: 'ended' as const,
      dueAt: new Date(2026, 10, 23, 14, 5).toISOString()
    }
    // The due time in the device's locale, as the desktop row writes it.
    const time = new Date(retry.dueAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit'
    })
    expect(time).toMatch(/05/)
    expect(sheetText('failed', retry)).toContain(
      `Retry 2 waits until ${time}: the worker process exited`
    )
  })

  it('shows that Orca gave up', () => {
    const retry = {
      attempt: 2,
      reason: 'the worker process exited',
      state: 'gave-up' as const,
      side: 'ended' as const,
      detail: 'at most 2 retries'
    }
    const texts = sheetText('failed', retry)
    expect(texts).toContain('Gave up at retry 2 (at most 2 retries): the worker process exited')
  })

  it('says which retry a restarted worker is', () => {
    const retry = {
      attempt: 1,
      reason: 'the worker process exited',
      state: 'restarted' as const,
      side: 'restart' as const
    }
    expect(sheetText('running', retry)).toContain(
      'Retry 1, started after: the worker process exited'
    )
  })

  it('leaves a worker with no retry as it was: its failure reason', () => {
    const texts = sheetText('failed')
    expect(texts).toContain('the worker process exited')
    expect(texts.some((text) => /Retry|Gave up|Restarted/.test(text))).toBe(false)
  })
})
