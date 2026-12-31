// BAD-2096: on the phone too, a tap meant for something else does not answer an approval that just
// appeared by itself. Through the real approval card, worker slot and room dock.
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
vi.mock('../../session/native-chat/transcript/message-content/MobileNativeChatMarkdown', () => ({
  MobileNativeChatMarkdown: ({ content }: { content: string }) => content
}))
vi.mock('../../platform/haptics/haptics', () => ({
  triggerSelection: () => {},
  triggerStart: () => {},
  triggerMediumImpact: () => {}
}))
vi.mock('react-native-gesture-handler', () => ({
  GestureHandlerRootView: ({ children }: { children?: React.ReactNode }) => children
}))
vi.mock('expo-notifications', async () =>
  (await import('../phone-compat/phone-compat-expo')).inertExpoPackage()
)
vi.mock('expo-clipboard', () => ({}))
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
// The chat view around the card: its transcript and message box are not under test.
vi.mock('../../session/native-chat/transcript/viewport/mobile-native-chat-pinch-zoom', () => ({
  useMobileNativeChatPinchGesture: () => ({ fontScale: 1, pinchGesture: undefined })
}))
vi.mock('../../session/native-chat/transcript/MobileNativeChatRowList', () => ({
  MobileNativeChatRowList: () => null
}))
vi.mock('../../session/native-chat/composer/MobileNativeChatDraftComposer', () => ({
  MobileNativeChatDraftComposer: () => null
}))
vi.mock('../../components/nav-bar/PullDownMenu', () => ({ PullDownMenu: () => null }))
vi.mock('../../components/sheets/ActionSheetModal', () => ({
  ActionSheetModal: ({ actions }: { actions: { label: string; onPress: () => void }[] }) =>
    actions.map((action) => (
      <button key={action.label} type="button" onClick={action.onPress}>
        {`Pick ${action.label}`}
      </button>
    ))
}))

import { MobileBotGroupApprovalDock } from '../../bots/MobileBotGroupApprovalDock'
import { MobileNativeChatPermission } from '../../session/native-chat/input/prompts/MobileNativeChatPermission'
import { MobileNativeChatPromptStrip } from '../../session/native-chat/input/prompts/MobileNativeChatPromptStrip'
import { useMobileNativeChatWorkerApprovalSlot } from '../../session/native-chat/input/prompts/MobileNativeChatWorkerApproval'
import type { MobileWorkerApproval } from '../../session/native-chat/input/prompts/use-mobile-worker-approvals'
import type { MobileChatPermission } from '../../session/native-chat/input/prompts/mobile-native-chat-permission'
import { MobileNativeChatView } from '../../session/native-chat/MobileNativeChatView'
import { ForkApprovalArrivals } from './approval-arrival'

const DELAY = 500

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  vi.useFakeTimers()
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

const draw = (node: React.ReactNode): void => act(() => root.render(node))
const pass = (ms: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
const control = (label: string): HTMLElement =>
  [...container.querySelectorAll<HTMLElement>('[role="button"],button')].find(
    (el) => (el.getAttribute('aria-label') ?? el.textContent)?.trim() === label
  )!
const tap = (label: string): Promise<void> =>
  act(async () => {
    control(label).click()
  })

const permission = (id: string): MobileChatPermission => ({
  title: `Run ${id}?`,
  toolName: 'Bash',
  detail: `make ${id}`,
  options: [
    { label: 'Allow', send: 'allow', intent: 'allow_once' },
    { label: 'Deny', send: 'deny', intent: 'reject_once', declines: true }
  ]
})

it('ignores a tap on a card that just appeared, then answers as usual', async () => {
  const sent: string[] = []
  const collapse = vi.fn()
  const chat = (shown: MobileChatPermission | null): React.ReactNode => (
    <ForkApprovalArrivals scope="chat-1" shown>
      {shown ? (
        <MobileNativeChatPermission
          permission={shown}
          onRespond={async (send) => (sent.push(send), true)}
          onCollapse={collapse}
        />
      ) : null}
    </ForkApprovalArrivals>
  )
  draw(chat(null))
  await pass(DELAY)
  draw(chat(permission('a')))
  await pass(DELAY - 1)
  expect(control('Allow').getAttribute('aria-disabled')).toBe('true')
  expect(control('Allow').hasAttribute('disabled')).toBe(false)
  await tap('Allow')
  expect(sent).toEqual([])
  expect(control('Allow')).toBeTruthy()

  await pass(1)
  expect(control('Allow').getAttribute('aria-disabled')).not.toBe('true')
  await tap('Allow')
  expect(sent).toEqual(['allow'])
  expect(collapse).not.toHaveBeenCalled()
})

it('answers at once on a card that is there as its chat opens', async () => {
  const sent: string[] = []
  const chat = (scope: string, id: string): React.ReactNode => (
    <ForkApprovalArrivals scope={scope} shown>
      <MobileNativeChatPermission
        key={id}
        permission={permission(id)}
        onRespond={async (send) => (sent.push(`${id}:${send}`), true)}
      />
    </ForkApprovalArrivals>
  )
  draw(chat('chat-1', 'a'))
  await tap('Allow')
  await pass(DELAY)
  draw(chat('chat-2', 'b'))
  await tap('Allow')
  expect(sent).toEqual(['a:allow', 'b:allow'])
})

it('holds a request that appears in the chat view, and not one there as the chat opens', async () => {
  const sent: string[] = []
  const view = (chat: string, id: string | null): React.ReactNode => (
    <MobileNativeChatView
      messages={[]}
      folded={[]}
      status="ready"
      streaming={null}
      sendSurfaceId={chat}
      draftKey={null}
      pending={[]}
      getSendCompletionGeneration={() => 0}
      getComposerEditGeneration={() => 0}
      onComposerTextChange={() => {}}
      onSend={async () => true}
      permission={id ? permission(id) : null}
      promptKey={id}
      onRespondPermission={async (send) => (sent.push(`${id}:${send}`), true)}
    />
  )
  draw(view('chat-1', 'a'))
  await tap('Allow')
  expect(sent).toEqual(['a:allow'])
  await pass(DELAY)
  draw(view('chat-1', 'b'))
  await tap('Allow')
  expect(sent).toEqual(['a:allow'])
  await pass(DELAY)
  await tap('Allow')
  expect(sent).toEqual(['a:allow', 'b:allow'])
})

const workerAsk: MobileWorkerApproval = {
  at: '2026-01-01T00:00:00.000Z',
  approval: {
    v: 1,
    approvalId: 'ask-1',
    state: 'open',
    worker: { handle: 'term-1', dispatchId: 'dispatch-1', taskId: 'task-1' },
    summary: { title: 'Run it?', tool: 'Bash', detail: 'make it', reason: null },
    allowedActions: ['allow', 'deny']
  },
  worker: {
    partyKey: 'worker-1',
    role: 'worker',
    label: 'Worker one',
    agentKind: 'claude',
    status: 'working'
  }
}

function WorkerSlot({
  open,
  typing,
  onAnswer
}: {
  open: MobileWorkerApproval[]
  typing: boolean
  onAnswer: (decision: string) => void
}): React.JSX.Element {
  const slot = useMobileNativeChatWorkerApprovalSlot(
    { open, receipts: [], answer: async (_entry, decision) => (onAnswer(decision), true) },
    false,
    null,
    typing
  )
  return (
    <ForkApprovalArrivals scope="chat-1" shown>
      <MobileNativeChatPromptStrip prompt={slot.strip} />
      {slot.card}
    </ForkApprovalArrivals>
  )
}

it.each([
  { how: 'appears', typing: false, answered: [] },
  { how: 'is expanded from its strip', typing: true, answered: ['allow'] }
])('a worker request that $how: answered $answered', async ({ typing, answered }) => {
  const answers: string[] = []
  const slot = (open: MobileWorkerApproval[]): React.ReactNode => (
    <WorkerSlot open={open} typing={typing} onAnswer={(decision) => answers.push(decision)} />
  )
  draw(slot([]))
  await pass(DELAY)
  draw(slot([workerAsk]))
  if (typing) {
    act(() =>
      container
        .querySelector<HTMLElement>('[data-testid="native-chat-prompt-strip"] [role="button"]')!
        .click()
    )
  }
  await tap('Allow')
  expect(answers).toEqual(answered)
})

it("holds a room member's request that appears, and not one the person picks", async () => {
  const sent: string[] = []
  const session = (id: string) => ({
    permission: permission(id),
    question: null,
    respondPermission: async (send: string) => (sent.push(`${id}:${send}`), true),
    respondQuestion: async () => true,
    cancelPrompt: async () => true
  })
  const members = [
    { botId: 'bot-a', sessionId: 'session-a' },
    { botId: 'bot-b', sessionId: 'session-b' }
  ]
  const room = (ids: string[]): React.ReactNode => (
    <MobileBotGroupApprovalDock
      group={{ members }}
      bots={[
        { id: 'bot-a', name: 'Ada' },
        { id: 'bot-b', name: 'Bea' }
      ]}
      sessions={new Map(ids.map((id) => [`session-${id}`, session(id)]))}
      keyboardLift={0}
      floor={0}
    />
  )
  draw(room([]))
  await pass(DELAY)
  draw(room(['a', 'b']))
  await tap('Allow')
  expect(sent).toEqual([])
  await tap('Pick Bea')
  await tap('Allow')
  expect(sent).toEqual(['b:allow'])
})
