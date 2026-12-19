// BAD-1993: a row that throws hides itself while its list and the other rows stay; the error screen's
// tools copy the phone's crash records and forget a paired computer, with no host connected.
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const stored = new Map<string, string>()
const clipboard = vi.hoisted(() => ({ text: '' }))
const hostStore = vi.hoisted(() => ({
  hosts: [] as { id: string; name: string; personalName?: string }[],
  removed: [] as string[]
}))
const alerts = vi.hoisted(() => ({
  last: null as null | { buttons: { text: string; onPress?: () => void }[] }
}))

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', Version: '27.3' },
  Pressable: 'Pressable',
  Text: 'Text',
  View: 'View',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles },
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove() {} }) },
  Alert: {
    alert: (
      _title: string,
      _message: string,
      buttons: { text: string; onPress?: () => void }[]
    ) => {
      alerts.last = { buttons }
    }
  }
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => stored.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      stored.set(key, value)
    }
  }
}))
vi.mock('expo-clipboard', () => ({
  setStringAsync: async (text: string) => {
    clipboard.text = text
    return true
  }
}))
vi.mock('expo-constants', () => ({
  default: { expoConfig: { version: '0.0.79', ios: { buildNumber: '20261219090000' } } }
}))
vi.mock('../../host-catalog/host-store', () => ({
  loadHosts: async () => hostStore.hosts.filter((host) => !hostStore.removed.includes(host.id)),
  removeHost: async (id: string) => {
    hostStore.removed.push(id)
  }
}))
vi.mock('../../theme/themed-styles', () => ({
  themedStyleSheet: () => () => ({}),
  useThemedStyles: () => new Proxy({}, { get: () => ({}) })
}))

const { ForkRowErrorBoundary } = await import('./ForkRowErrorBoundary')
const { ForkCrashRecoveryTools } = await import('./ForkCrashRecoveryTools')
const { recordNativeRenderError } = await import('../../diagnostics/native-render-log')
const { LAUNCH_CRASH_STREAK_KEY } = await import('../../fork/crash-safety/launch-crash-streak')

function Thrower(): never {
  throw new TypeError('kept.toSorted is not a function')
}

beforeEach(() => {
  stored.clear()
  clipboard.text = ''
  hostStore.hosts = [
    { id: 'h1', name: 'Desk' },
    { id: 'h2', name: 'Lab box', personalName: 'Lab' }
  ]
  hostStore.removed = []
  alerts.last = null
})

describe('crash recovery (BAD-1993)', () => {
  it('hides only the row that throws, and does not count it as a crashing launch', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(
        <>
          <ForkRowErrorBoundary name="agent">
            <Thrower />
          </ForkRowErrorBoundary>
          <ForkRowErrorBoundary name="agent">
            <text>Other row</text>
          </ForkRowErrorBoundary>
        </>
      )
    })
    expect(renderer.toJSON()).toEqual({ type: 'text', props: {}, children: ['Other row'] })
    expect(stored.get(LAUNCH_CRASH_STREAK_KEY)).toBeUndefined()
    act(() => renderer.unmount())
  })

  it('copies the crash records and forgets the computer the owner picks', async () => {
    recordNativeRenderError(new TypeError('kept.toSorted is not a function'), 'index')
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ForkCrashRecoveryTools safeMode={false} />)
    })
    const button = (label: string) =>
      renderer.root.findAll(
        (node) =>
          node.props.accessibilityRole === 'button' &&
          (node.props.accessibilityLabel === label ||
            node.findAll((child) => child.props.children === label).length > 0)
      )[0]!

    await act(async () => button('Copy report').props.onPress())
    expect(clipboard.text).toContain('App: 0.0.79 (20261219090000)')
    expect(clipboard.text).toContain('/index: ')
    expect(clipboard.text).toContain('TypeError: kept.toSorted is not a function')
    expect(clipboard.text).toContain('Paired computers: 2')
    expect(clipboard.text).not.toContain('Lab')

    expect(renderer.root.findAll((node) => node.props.children === 'Lab')).not.toHaveLength(0)
    await act(async () => button('Forget Lab').props.onPress())
    await act(async () => alerts.last!.buttons.find((b) => b.text === 'Forget')!.onPress!())
    expect(hostStore.removed).toEqual(['h2'])
    expect(renderer.root.findAll((node) => node.props.children === 'Lab')).toHaveLength(0)
    act(() => renderer.unmount())
  })
})
