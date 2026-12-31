// Fork (BAD-1996): the phone's Home agents, Home bots and a bot's Items drawn from host data, on the
// phone engine profile, as a Blackfish build. The release preflight runs this file in the mobile tree
// of the build on TestFlight (its own copy, or this one when that build predates it) with the host
// data the checked commit's host code produced (BLACKFISH_PHONE_HOST_DATA, a JSON file). Any thrown
// render, including one a row's error boundary hides, fails it.
import { readFileSync } from 'node:fs'
import { createElement, type ReactElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// A Blackfish build: its brand step runs on every translated string (BAD-1950), as on TestFlight.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_BLACKFISH_CLOUD_PROVIDER = 'blackfish'
  process.env.EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN = 'example.test'
})
vi.mock('react-native', async () => (await import('./phone-compat-native')).phoneCompatNative())
vi.mock('lucide-react-native', () => namedHosts())
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: () => Promise.resolve(null),
    setItem: () => Promise.resolve(),
    removeItem: () => Promise.resolve(),
    getAllKeys: () => Promise.resolve([]),
    multiGet: () => Promise.resolve([]),
    multiRemove: () => Promise.resolve()
  }
}))
vi.mock('expo-router', () => ({
  useRouter: () => ({ push() {}, replace() {}, back() {}, navigate() {} }),
  router: { push() {}, replace() {}, back() {}, navigate() {} },
  useLocalSearchParams: () => ({}),
  useFocusEffect: () => {},
  useNavigation: () => ({ addListener: () => () => {}, setOptions() {} }),
  Stack: { Screen: () => null },
  Link: ({ children }: { children?: unknown }) => children
}))
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaView: 'SafeAreaView',
  SafeAreaProvider: ({ children }: { children?: unknown }) => children
}))
vi.mock('react-native-gesture-handler', async () => {
  const { chainable } = await import('./phone-compat-native')
  return { ...namedHostsObject(), Gesture: chainable(), GestureDetector: 'GestureDetector' }
})
vi.mock('react-native-reanimated', async () =>
  (await import('./phone-compat-expo')).phoneCompatReanimated()
)
vi.mock('expo-image', () => ({ Image: 'Image' }))
vi.mock('expo', async () => (await import('./phone-compat-expo')).phoneCompatExpo())
vi.mock('expo-constants', () => ({
  default: {
    expoConfig: { version: '0.0.0', ios: { buildNumber: '1' }, extra: {} },
    executionEnvironment: 'standalone',
    appOwnership: null
  },
  ExecutionEnvironment: { Bare: 'bare', Standalone: 'standalone', StoreClient: 'storeClient' }
}))
vi.mock('expo-modules-core', async () => (await import('./phone-compat-expo')).phoneCompatExpo())
for (const name of [
  'expo-notifications',
  'expo-secure-store',
  'expo-localization',
  'expo-network',
  'expo-clipboard',
  'expo-file-system',
  'expo-linking',
  'expo-keep-awake',
  'expo-task-manager',
  'expo-document-picker',
  'expo-image-picker',
  'expo-camera',
  'expo-splash-screen',
  'expo-status-bar'
]) {
  vi.doMock(name, async () => (await import('./phone-compat-expo')).inertExpoPackage())
}

function namedHostsObject(): Record<string, unknown> {
  return Object.fromEntries(
    [
      'GestureHandlerRootView',
      'Swipeable',
      'ScrollView',
      'FlatList',
      'Pressable',
      'TouchableOpacity'
    ].map((name) => [name, name])
  )
}

/** A module whose every export is an inert host element named after it (icon sets). */
function namedHosts(): Record<string, unknown> {
  return new Proxy(
    {},
    {
      get: (_, name) =>
        name === 'then' || typeof name !== 'string' ? undefined : name === '__esModule' || name,
      has: (_, name) => typeof name === 'string' && name !== 'then'
    }
  )
}

type HostSet = {
  name: string
  host: { id: string; name: string; endpoint: string; platform: string }
  replies: Record<string, unknown>
}

function hostData(): { format: number; sets: HostSet[] } {
  const file = process.env.BLACKFISH_PHONE_HOST_DATA
  if (!file) {
    throw new Error(
      'BLACKFISH_PHONE_HOST_DATA names no host data file (config/scripts/fork/phone-checks.mjs writes one)'
    )
  }
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** A connected computer that answers each method from the host data, and refuses the rest. */
function hostClient(replies: Record<string, unknown>) {
  const asked: string[] = []
  const client = {
    asked,
    sendRequest: async (method: string) => {
      asked.push(method)
      return Object.hasOwn(replies, method)
        ? { id: method, ok: true, result: structuredClone(replies[method]) }
        : { id: method, ok: false, error: { code: 'method_not_found', message: 'Unknown method' } }
    },
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 0,
    getGeneration: () => 1,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  return client
}

/** Everything React reports as thrown while drawing: caught by a boundary or not. */
const thrown: string[] = []
let renderer: ReactTestRenderer | undefined

async function draw(element: ReactElement): Promise<void> {
  const { RpcClientProvider } = await import('../../transport/connection/client-context')
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => {
    renderer = create(
      createElement(
        QueryClientProvider,
        { client: queries },
        createElement(RpcClientProvider, null, element)
      )
    )
  })
}

function drawnText(): string {
  return JSON.stringify(renderer?.toJSON() ?? null)
}

beforeAll(async () => {
  const { setForkBrandEnabled } = await import('../../../../src/shared/fork/brand/fork-brand')
  setForkBrandEnabled(true)
  const report = (args: unknown[]) => {
    const error = args.find((arg) => arg instanceof Error)
    const text = args.map(String).join(' ')
    if (
      error ||
      /\b(TypeError|RangeError|SyntaxError|ReferenceError|is not a function)\b/.test(text)
    ) {
      thrown.push(error instanceof Error ? `${error.name}: ${error.message}` : text.slice(0, 400))
    }
  }
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => report(args))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  const seen = thrown.splice(0)
  expect(seen, 'a screen threw while drawing host data').toEqual([])
})

const data = hostData()
const NOW = 1_800_000_000_000

describe.each(data.sets)('host data: $name', (set) => {
  const hostId = set.host.id
  const hosts = [{ id: hostId, name: set.host.name }]
  const hostStates = { [hostId]: 'connected' as const }

  async function worktreeInfo() {
    const { homeWorktreeCountsQuery } =
      await import('../../worktree/catalog/home-host-worktree-fetch')
    const { homeWorktreeInfo } = await import('../../worktree/catalog/home-worktree-info')
    const client = hostClient(set.replies)
    const counts = await homeWorktreeCountsQuery.fetch!(
      client as never,
      { exec: 'local' } as never,
      {} as never,
      undefined,
      { hostId } as never
    )
    const info = homeWorktreeInfo(
      hostId,
      { data: counts, dataUpdatedAt: NOW, failed: false },
      () => true
    )
    return { [hostId]: info! }
  }

  it('draws the Agents tab', async () => {
    const info = await worktreeInfo()
    expect(info[hostId]!.agents?.length ?? 0).toBeGreaterThan(0)
    const { MobileHomeAgentsTab } = await import('../../home/tabs/MobileHomeAgentsTab')
    const homeData = {
      sortedHosts: hosts,
      hostCatalog: hosts,
      allClients: [{ hostId, client: hostClient(set.replies), state: 'connected' }],
      homeFocused: true,
      hostStates,
      worktreeInfo: info,
      unreachableHosts: new Set<string>(),
      hostCatalogLoaded: true,
      agentList: { hosts, hostStates, worktreeInfo: info, now: NOW },
      refreshAgents: () => Promise.resolve()
    }
    await draw(
      createElement(MobileHomeAgentsTab as never, {
        data: homeData,
        handlers: { onOpen() {}, onLongPress() {}, onSetRead() {}, onClear() {} },
        active: true,
        segment: 'sessions',
        onSegmentChange: () => {},
        onBarHeightChange: () => {}
      })
    )
    expect(drawnText().length).toBeGreaterThan(100)
  })

  it('draws the Home bot rows', async () => {
    const info = await worktreeInfo()
    const { homeBotsQuery } = await import('../../home/bots/home-bots-query')
    const { homeBotRows } = await import('../../home/bots/home-bot-rows')
    const { MobileHomeBotRows } = await import('../../home/bots/MobileHomeBotRow')
    const { translate } = await import('../../i18n/mobile-i18n')
    const computer = await homeBotsQuery.fetch!(
      hostClient(set.replies) as never,
      { exec: 'local' } as never,
      {} as never,
      undefined,
      { hostId } as never
    )
    const bots = homeBotRows({
      hosts,
      hostStates,
      unreachableHosts: new Set(),
      botsByHost: { [hostId]: computer },
      freshHosts: new Set([hostId]),
      kept: {},
      hydrated: new Set([hostId]),
      worktreeInfo: info,
      now: NOW,
      t: translate
    } as never)
    expect(bots.rows.length).toBeGreaterThan(0)
    await draw(createElement(MobileHomeBotRows, { rows: bots.rows, onOpen: () => {} }))
    expect(drawnText().length).toBeGreaterThan(100)
  })

  it("draws a bot's Items", async () => {
    const { readBotItems } = await import('../../bots/items/bot-item-operations')
    const { MobileBotItemsTab } = await import('../../bots/items/MobileBotItemsTab')
    const listing = set.replies['bots.list'] as { bots: { id: string }[] }
    const read = await readBotItems(hostClient(set.replies) as never, listing.bots[0]!.id)
    const items = 'value' in read ? read.value : null
    expect(items?.items.length ?? 0).toBeGreaterThan(0)
    await draw(
      createElement(MobileBotItemsTab as never, {
        bot: listing.bots[0],
        items: {
          read: items,
          landed: true,
          noteSeen: () => {},
          items: [],
          error: null,
          retry: () => {},
          currentReads: 1,
          loadMoreClosed: null,
          closedEnded: true
        },
        filter: { chatIds: null, botIds: null, needsYou: false },
        onClearFilter: () => {},
        staleDays: null,
        seenEventId: 'e1',
        now: NOW,
        online: true,
        hostName: set.host.name,
        selected: new Set<string>(),
        onSelected: () => {},
        onOpen: () => {},
        setSheet: () => {},
        after: null,
        asks: [],
        askOpeners: { chat() {}, worker() {}, access() {} },
        client: hostClient(set.replies),
        showToast: () => {}
      })
    )
    expect(drawnText().length).toBeGreaterThan(100)
  })
})
