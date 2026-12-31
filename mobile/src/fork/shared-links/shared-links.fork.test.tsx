// BAD-2164: the phone's Shared links sheet lists the computer's skill and artifact links too, says
// when a list did not load, and offers no way to stop one. Through the real sheet content and reader.
// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { translate } from '../../i18n/mobile-i18n'

vi.hoisted(() => Reflect.set(globalThis, '__DEV__', false))
vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('react-native-reanimated', async () =>
  Object.assign(
    (await import('../../fork/phone-compat/phone-compat-expo')).phoneCompatReanimated(),
    { View: 'div' }
  )
)
vi.mock('expo-modules-core', async () =>
  (await import('../../fork/phone-compat/phone-compat-expo')).phoneCompatExpo()
)
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('expo', () => ({
  requireOptionalNativeModule: () => null,
  requireNativeModule: () => ({})
}))
vi.mock('react-native-svg', () => {
  const names = ['Svg', 'Circle', 'Defs', 'G', 'Line', 'LinearGradient', 'Mask', 'Path', 'Polygon']
  const more = ['Polyline', 'RadialGradient', 'Rect', 'Stop', 'default']
  return Object.fromEntries([...names, ...more].map((name) => [name, () => null]))
})
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => translate,
  useMobileUiLocale: () => 'en'
}))
vi.mock('../../platform/haptics/haptics', () => ({
  triggerSelection: () => {},
  triggerStart: () => {},
  triggerMediumImpact: () => {}
}))
vi.mock('react-native-gesture-handler', () => ({
  GestureHandlerRootView: ({ children }: { children?: React.ReactNode }) => children
}))
vi.mock('expo-clipboard', () => ({ setStringAsync: async () => true }))
vi.mock('expo-constants', () => ({ default: {} }))
vi.mock('expo-document-picker', () => ({}))
vi.mock('expo-file-system', () => ({
  File: class {},
  Directory: class {},
  Paths: {},
  FileMode: {}
}))
vi.mock('expo-image-picker', () => ({}))
vi.mock('expo-keep-awake', () => ({}))
vi.mock('expo-localization', () => ({ getLocales: () => [], useLocales: () => [] }))
vi.mock('expo-router', () => ({
  useGlobalSearchParams: () => ({}),
  usePathname: () => '/',
  useRouter: () => ({}),
  useFocusEffect: () => {},
  useLocalSearchParams: () => ({}),
  useNavigation: () => ({})
}))
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}))
vi.mock('../../components/nav-bar/PullDownMenu', () => ({ PullDownMenu: () => null }))

import { MobileSharedLinks } from '../../bots/sharing/MobileSharedLinks'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const artifact = (slug: string, title: string) => ({
  shareUrl: `https://share.example.test/a/${slug}`,
  artifact: { slug, title, updatedAt: '2026-03-01T10:00:00.000Z', sourceContentType: 'text/html' }
})
const skill = {
  name: 'garden-notes',
  url: 'https://share.example.test/skills/share/one',
  createdAt: '2026-03-01T10:00:00.000Z'
}

type Answer = (params: { cursor?: string }) => unknown

/** A computer that answers these methods, and refuses the rest as one without them does. */
async function show(answers: Record<string, Answer>): Promise<string[]> {
  const asked: string[] = []
  const client = {
    sendRequest: async (method: string, params: { cursor?: string } | null) => {
      asked.push(method)
      const answer = answers[method]
      return answer
        ? { id: '1', ok: true, result: answer(params ?? {}) }
        : { id: '1', ok: false, error: { code: 'method_not_found', message: 'Unknown method' } }
    },
    getState: () => 'connected'
  }
  await act(async () => {
    root.render(
      <MobileSharedLinks
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sheet only sends requests.
        client={client as unknown as RpcClient}
        bots={[]}
        online
        showToast={() => {}}
        onOpen={() => {}}
        header={null}
      />
    )
  })
  return asked
}

const ok =
  (value: unknown): Answer =>
  () => ({ status: 'ok', value })
const text = (): string => container.textContent ?? ''
const press = (label: string): Promise<void> =>
  act(async () => {
    ;[...container.querySelectorAll<HTMLElement>('[role="button"],button')]
      .find((el) => (el.getAttribute('aria-label') ?? el.textContent)?.trim() === label)!
      .click()
  })

it('lists skill and artifact links page by page, and never asks to stop one', async () => {
  const asked = await show({
    'bots.share.status': ok([]),
    'fork.skillShares.list': ok([skill]),
    'artifacts.mobileList': ({ cursor }) => ({
      status: 'ok',
      value: cursor
        ? { artifacts: [artifact('two', 'Second page')], nextCursor: null }
        : { artifacts: [artifact('one', 'Garden plan')], nextCursor: 'next' }
    })
  })
  expect(text()).toContain('garden-notes')
  expect(text()).toContain('share.example.test/a/one')
  await press('Load more')
  expect(text()).toContain('Garden plan')
  expect(text()).toContain('Second page')
  expect(text()).not.toContain('Load more')
  expect(new Set(asked)).toEqual(
    new Set(['bots.share.status', 'fork.skillShares.list', 'artifacts.mobileList'])
  )
  expect(container.querySelector('[aria-label^="Stop"]')).toBeNull()
})

it('asks for an update on an older computer, and still lists what it has', async () => {
  await show({
    'bots.share.status': ok([]),
    'artifacts.mobileList': ok({ artifacts: [artifact('one', 'Garden plan')] })
  })
  expect(text()).toContain('Update the app on the computer to see these here.')
  expect(text()).not.toContain('No skill links.')
  expect(text()).toContain('Garden plan')
})

it.each([
  { how: 'fails', answer: undefined, says: 'Couldn\u2019t load the artifact links.' },
  { how: 'is of no known shape', answer: 7, says: 'Couldn\u2019t load the artifact links.' },
  {
    how: 'is signed out',
    answer: { status: 'reconnect-required' },
    says: 'Sign in to the account'
  },
  {
    how: 'has publishing off',
    answer: { status: 'disabled' },
    says: 'Publishing artifacts is off'
  },
  {
    how: 'has rows this app cannot read',
    answer: { status: 'ok', value: { artifacts: [null, { shareUrl: 'javascript:alert(1)' }] } },
    says: 'Some links here can\u2019t be shown'
  }
])('says so, not that there are none, when the list $how', async ({ answer, says }) => {
  await show({
    'bots.share.status': ok([]),
    'fork.skillShares.list': ok([]),
    'artifacts.mobileList': () => {
      if (answer === undefined) {
        throw new Error('timed out')
      }
      return answer
    }
  })
  expect(text()).toContain(says)
  expect(text()).not.toContain('No published artifacts.')
  expect(text()).toContain('No skill links.')
})
