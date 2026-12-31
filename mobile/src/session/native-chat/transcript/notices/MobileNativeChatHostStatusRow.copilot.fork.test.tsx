// BAD-1481: a Copilot chat on a copilot older than 1.0.121 shows the outdated warning on the phone
// in the desktop's words, names the paired server whose copilot is old, and offers no agy update.
import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_HOST_STATUS_COPY } from '../../../../../../src/shared/agent-session/view/agent-session-host-status-rows'
import { MobileNativeChatHostStatusRow } from './MobileNativeChatHostStatusRow'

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
// The notice card's sheet stays closed here; it alone pulls in reanimated.
vi.mock('../messages/MobileNativeChatEventSheet', () => ({
  MobileNativeChatEventSheet: 'MobileNativeChatEventSheet'
}))
// The card's morph and buttons animate through reanimated; plain hosts stand in.
vi.mock('../../../../components/motion/css-transition', () => ({
  cssTransition: () => ({}),
  MotionView: 'MotionView'
}))
vi.mock('../../../../components/motion/AutoHeight', () => ({ AutoHeight: 'AutoHeight' }))
// The button is a native pressable; a host element with its label stands in.
vi.mock('../../../../components/sheets/SheetPrimaryButton', () => ({
  SheetPrimaryButton: 'SheetPrimaryButton'
}))
// The agy update card reads the host's update runs; a Copilot notice must never reach it.
vi.mock('../../../../host-screen/identity/updates/host-agent-cli-updates', () => ({
  useHostAgentCliUpdates: () => {
    throw new Error('a Copilot notice opened the agy update card')
  }
}))

const NOTICE = AGENT_SESSION_HOST_STATUS_COPY['copilot-outdated']

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

function render(hostName: string | null, onRunInTerminal?: (command: string) => void) {
  act(() => {
    tree = create(
      createElement(MobileNativeChatHostStatusRow, {
        presentation: 'copilot-outdated',
        tone: 'warning',
        fontScale: 1,
        names: {
          hostName,
          onRunInTerminal,
          cliUpdate: {
            kind: 'rpc',
            hostId: 'host-1',
            online: true,
            ready: true,
            run: () => {}
          }
        } as never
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
  return { texts, buttons: tree!.root.findAllByType('SheetPrimaryButton' as never) }
}

describe('the outdated copilot notice on the phone', () => {
  it("says the desktop's words and names the paired server whose copilot is old", () => {
    const { texts, buttons } = render('build box', () => {})
    // The card lays the sentence out twice, once out of sight to measure it.
    expect([...new Set(texts)]).toEqual([`On build box: ${NOTICE}`])
    expect(buttons).toHaveLength(0)
  })

  it('says the notice alone when the phone knows no host name', () => {
    expect([...new Set(render(null).texts)]).toEqual([NOTICE])
  })
})
