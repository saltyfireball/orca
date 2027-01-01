// @vitest-environment happy-dom
// BAD-2344 (FORK.md): a group's menu on the computer's page, through the real menu and sheet, and the
// end of a bot's settings. Only the page's connections and the sheet's native drawer are stood in.
import { createElement, type ReactElement, type ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { ConnectionState } from '../../transport/connection/connection-state'

vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('react-native-reanimated', async () =>
  (await import('../phone-compat/phone-compat-expo')).phoneCompatReanimated()
)
vi.mock('expo-modules-core', async () =>
  (await import('../phone-compat/phone-compat-expo')).phoneCompatExpo()
)
vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: 'SafeAreaView',
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}))
vi.mock('../../platform/haptics/haptics', () => ({ triggerSelection: () => {} }))
vi.mock('expo-router', () => ({ useRouter: () => ({}) }))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {} }
}))
const route = vi.hoisted((): { current: object } => ({ current: {} }))
vi.mock('../../worktree/execution-hosts/use-workspace-client', () => ({
  useWorkspaceClient: () => route.current
}))
vi.mock('../../host-catalog/use-host-profile', () => ({
  useHostProfile: (id: string) => ({ id, name: 'Studio' })
}))
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<object>()),
  useQueryClient: () => ({})
}))
vi.mock('../../components/bottom-drawer/BottomDrawer', () => ({
  BottomDrawer: ({ visible, children }: { visible: boolean; children: ReactNode }) =>
    visible ? children : null
}))
vi.mock('react-native-gesture-handler', async () => ({
  Gesture: (await import('../phone-compat/phone-compat-native')).chainable(),
  GestureDetector: 'GestureDetector'
}))
vi.mock('../../components/motion/css-transition', () => ({
  MotionView: 'MotionView',
  cssTransition: () => ({})
}))
// Sheets this test opens none of, which reach native-only modules.
vi.mock('../../bots/MobileBotGroupMembers', () => ({ MobileBotGroupMembers: () => null }))
vi.mock('../../bots/MobileBotsReorderSheet', () => ({ MobileBotsReorderSheet: () => null }))
vi.mock('../../components/nav-bar/PullDownMenu', () => ({ PullDownMenu: () => null }))
vi.mock('../../bots/MobileBotGroupDeleteConfirm', () => ({
  MobileBotGroupDeleteConfirm: () => null
}))

import {
  useMobileBotGroupEditor,
  type MobileBotGroupEditor
} from '../../bots/use-mobile-bot-group-editor'
import { useForkDeleteOffLine } from './delete-off'
import { MobileBotSettingsRoot } from '../../bots/settings/MobileBotSettingsRoot'

const SERVER: ExecutionHostId = 'runtime:build'
const ON_SERVER =
  'Delete is off: Build box is not connected. Remove it on Studio, in Settings > Remote Orca servers.'
const ON_COMPUTER =
  'Delete is off: Studio is not connected. Edit computer can remove it from this phone, unless it is on your Orca account.'

const group: BotGroup = {
  id: 'crew',
  name: 'Crew',
  hostId: 'local',
  revision: 1,
  folder: 'crew',
  folderWorkspaceId: 'fw-crew',
  createdAt: 1,
  members: [],
  threads: [],
  replyMode: { kind: 'mentions' }
}

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

function draw(element: ReactElement): ReactTestInstance {
  act(() => {
    tree = create(element)
  })
  return tree!.root
}
const textOf = (node: ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')
const deleteOff = (root: ReactTestInstance): boolean =>
  root.find((node) => 'disabled' in node.props && node.props.title?.startsWith?.('Delete')).props
    .disabled

function openMenu(connState: ConnectionState, serverUp: boolean, on: ExecutionHostId) {
  const controller = {
    client: {},
    hostId: 'studio',
    router: {},
    hostCapabilities: ['mobile.desktop-relay.v1'],
    connState,
    hidden: false,
    bots: [],
    newBot: { created: () => {} },
    state: {
      hostName: 'Studio',
      setActionError: () => {},
      serverWorkspaces: {
        hosts: [
          {
            hostId: SERVER,
            label: 'Build box',
            health: serverUp ? 'available' : 'disconnected',
            relay: serverUp ? 'ready' : 'unavailable'
          }
        ]
      }
    }
  }
  let editor: MobileBotGroupEditor | undefined
  function Page() {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the editor reads only these fields.
    editor = useMobileBotGroupEditor(controller as never)
    return editor.sheets
  }
  const root = draw(createElement(Page))
  act(() => editor?.showActions(group, on))
  return root
}

it.each<[string, ConnectionState, boolean, ExecutionHostId, string]>([
  ["the computer's server is down", 'connected', false, SERVER, ON_SERVER],
  ['the computer is down', 'disconnected', true, 'local', ON_COMPUTER],
  ['the computer a server is reached through is down', 'disconnected', true, SERVER, ON_COMPUTER]
])("says why a group's Delete is off and where to go: %s", (_name, state, up, on, line) => {
  const root = openMenu(state, up, on)
  expect(textOf(root)).toContain(line)
  expect(deleteOff(root)).toBe(true)
})

it.each<ExecutionHostId>([SERVER, 'local'])(
  "keeps a group's Delete while its host answers",
  (on) => {
    const root = openMenu('connected', on === SERVER, on)
    expect(textOf(root)).not.toContain('Delete is off')
    expect(deleteOff(root)).toBe(false)
  }
)

it('names the same on the own route of a bot or group', () => {
  function Line({ host }: { host: string }) {
    return createElement('p', null, useForkDeleteOffLine('studio', host))
  }
  const line = (host: string, at: object) => {
    route.current = at
    return textOf(draw(createElement(Line, { host })))
  }
  const workspaceServer = {}
  const up = { pairedHostState: 'connected', state: 'connected' }
  const down = { pairedHostState: 'disconnected', state: 'disconnected' }
  expect(line('Build box', { ...up, state: 'disconnected', workspaceServer })).toBe(ON_SERVER)
  expect(line('Build box', { ...down, workspaceServer })).toBe(ON_COMPUTER)
  expect(line('Studio', down)).toBe(ON_COMPUTER)
  expect(line('Studio', up)).toBe('')
})

it("says it under the Delete of a bot's settings", () => {
  const bot: Bot = {
    id: 'helper',
    name: 'Helper',
    hostId: 'local',
    folder: 'helper',
    folderWorkspaceId: 'fw-helper',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1
  }
  const nothing = () => {}
  const root = draw(
    createElement(MobileBotSettingsRoot, {
      bot,
      avatar: { kind: 'text', text: 'H' },
      hostName: 'Build box',
      online: false,
      locked: true,
      open: nothing,
      setActive: nothing,
      setNotification: nothing,
      setWorkChoice: nothing,
      onDelete: nothing,
      deleteOff: ON_SERVER,
      header: null,
      rows: []
    })
  )
  expect(deleteOff(root)).toBe(true)
  expect(textOf(root).endsWith(ON_SERVER)).toBe(true)
})
