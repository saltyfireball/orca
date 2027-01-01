/** @vitest-environment happy-dom */
// BAD-2342, BAD-2344 (FORK.md): a server that is gone, over the real store, bot listing, rows and menus. Only the
// desktop's own answers are stood in, and the gone host's status read never ends.
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RuntimeServersPageProvider } from '@/components/settings/runtime-environments/runtime-servers-page-context'
import { RuntimeServerList } from '@/components/settings/runtime-environments/server-rows/runtime-server-list'
import { BotGroupMembersDialog } from '@/components/bots/groups/BotGroupMembersDialog'
import { BotSettingsView } from '@/components/bots/settings-view/BotSettingsView'
import { BotGroupRow } from '@/components/bots/sidebar/rows/BotGroupRow'
import { BotRow } from '@/components/bots/sidebar/rows/BotRow'
import { TooltipProvider } from '@/components/ui/tooltip'
import { publishBots, readBots, stampBotHost } from '@/lib/bot-catalog-snapshot'
import {
  publishBotGroups,
  readBotGroups,
  stampBotGroupHost
} from '@/lib/bot-group-catalog-snapshot'
import { syncBotHostListing } from '@/lib/bot-host-listing'
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { PublicKnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'

const initial = useAppStore.getState()
const GONE: ExecutionHostId = 'runtime:gone'
const KEPT: ExecutionHostId = 'runtime:kept'
const BOTS_LEAVE =
  'Its bots and group chats leave the sidebar on this computer. Nothing on the host is deleted.'
let root: Root | undefined

const server = (id: string): PublicKnownRuntimeEnvironment => ({
  id,
  name: `${id} box`,
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: null,
  endpoints: [
    { id: 'ws', kind: 'websocket', label: 'WebSocket', endpoint: 'ws://127.0.0.1:41000' }
  ],
  preferredEndpointId: 'ws',
  connectionDependency: 'ssh-tunnel',
  orcadDeployment: {
    sshTargetId: `ssh-${id}`,
    sshTargetGeneration: 1,
    localPort: 41_000,
    remotePort: 6768
  }
})

const statusOf = (id: string, up: boolean): RuntimeEnvironmentStatus => ({
  status: up ? createCompatibleRuntimeStatusResponse(id).result : null,
  checkedAt: 1
})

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

/** What the app's store says of the saved servers, and the bot listing that follows it. */
function listServers(up: Record<string, boolean>): void {
  const statuses = new Map(Object.entries(up).map(([id, answers]) => [id, statusOf(id, answers)]))
  const runtimeEnvironments = Object.keys(up).map(server)
  useAppStore.setState({
    runtimeEnvironments,
    runtimeEnvironmentCatalogHydrated: true,
    runtimeStatusByEnvironmentId: statuses
  })
  syncBotHostListing(
    {
      runtimeEnvironments,
      runtimeEnvironmentCatalogHydrated: true,
      folderWorkspaces: [],
      runtimeStatusByEnvironmentId: statuses
    },
    false
  )
}

async function render(node: ReactElement): Promise<void> {
  root = createRoot(document.body.appendChild(document.createElement('div')))
  const confirmed = { value: async () => true }
  const app = createElement(ConfirmationDialogContext.Provider, confirmed, node)
  await act(async () => root?.render(createElement(TooltipProvider, null, app)))
}

const menuItem = (label: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
    item.textContent?.startsWith(label)
  )
const isOff = (item: HTMLElement | undefined): boolean =>
  item?.hasAttribute('data-disabled') ?? true

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('api', { app: { onAutomaticUnload: () => () => {} } })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
  act(() => {
    listServers({})
    useAppStore.setState(initial, true)
  })
})

describe('the row of a server this computer set up over SSH', () => {
  const never = new Promise<never>(() => {})
  const held = {
    environmentId: 'gone',
    sshTargetId: 'ssh-gone',
    activeVersion: '1.0.0',
    previousVersion: null,
    activatedAt: null,
    rollbackAvailable: false,
    recovery: null,
    terminals: { liveSessions: 0, startedSinceActivation: 0, daemonProtocolVersion: null },
    migration: null,
    deferredUpdate: {
      outcome: 'deferred',
      code: 'orcad_update_terminals_running',
      reason: 'Terminals are running.',
      candidateVersion: '1.1.0',
      deferredAt: '2026-01-01T00:00:00.000Z'
    }
  }

  async function openRow(up: boolean, error: string | null, status: Promise<unknown>) {
    const forget = vi.fn(async () => ({ outcome: 'forgotten' }))
    const api = { getStatus: () => status, forget }
    listServers({ gone: up })
    const nothing = (): void => {}
    const list = createElement(RuntimeServerList, {
      environments: [server('gone')],
      detailsByEnvironmentId: {
        gone: {
          status: up ? 'ready' : 'error',
          runtimeStatus: null,
          compatibility: null,
          error
        }
      },
      activeRuntimeEnvironmentId: null,
      remoteServerUpdates: new Map(),
      remoteServerUpdatesRunning: false,
      connectingIds: new Set<string>(),
      switchingValue: null,
      disconnectingId: null,
      removingId: null,
      isBusy: false,
      managedCatalog: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the row calls only these two.
        api: api as never,
        targets: [],
        emptyTargets: [],
        pending: [],
        loadFailed: false,
        resumingId: null,
        reload: async () => {},
        resume: async () => {}
      },
      onConnect: nothing,
      onDisconnect: nothing,
      onRemove: nothing,
      onMakeDefault: nothing,
      onCheckForUpdates: nothing,
      onRecheck: nothing,
      rechecking: false,
      onChanged: nothing
    })
    await render(createElement(RuntimeServersPageProvider, null, list))
    const trigger = document.querySelector('button[aria-label^="More actions for"]')
    await act(async () =>
      trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    )
    return forget
  }

  it.each([
    ['Unreachable, its status read still waiting', 'connect ETIMEDOUT', never],
    ['Disconnected, its status read still waiting', null, never],
    ['gone since a status with a deferred update', 'connect ETIMEDOUT', Promise.resolve(held)]
  ])('removes it without the host: %s', async (_name, error, status) => {
    const forget = await openRow(false, error, status)
    expect(isOff(menuItem('Forget'))).toBe(false)

    await act(async () => menuItem('Forget')?.click())
    expect(document.body.textContent).toContain(BOTS_LEAVE)
    const confirm = [...document.querySelectorAll('button')].find(
      (button) => button.textContent === 'Forget on this desktop'
    )
    expect(confirm?.disabled).toBe(false)
    await act(async () => confirm?.click())
    expect(forget).toHaveBeenCalledWith({ selector: 'gone' })
  })

  it('offers only Stop while the server answers', async () => {
    await openRow(true, null, Promise.resolve({ ...held, deferredUpdate: null }))
    expect(isOff(menuItem('Stop'))).toBe(false)
    expect(menuItem('Forget')).toBeUndefined()
  })
})

describe('the bots of a server', () => {
  const answer = { threadReplies: false, webhooks: undefined }

  function seed(): void {
    act(() => {
      listServers({ gone: true, kept: true })
      for (const host of [GONE, KEPT]) {
        publishBots([bot], answer, host)
        publishBotGroups([group], host)
      }
      listServers({ gone: false, kept: true })
    })
  }
  const hostsOf = (entries: readonly { hostId: ExecutionHostId }[]) =>
    entries.map((entry) => entry.hostId)

  it('leave with it, and a bot and group of the same name and id on another server stay', () => {
    seed()
    expect(hostsOf(readBots())).toEqual([GONE, KEPT])
    expect(hostsOf(readBotGroups())).toEqual([GONE, KEPT])

    act(() => listServers({ kept: true }))

    expect(hostsOf(readBots())).toEqual([KEPT])
    expect(hostsOf(readBotGroups())).toEqual([KEPT])
  })

  const botRow = (hostId: ExecutionHostId) =>
    createElement(BotRow, {
      bot: stampBotHost(hostId, bot),
      home: makeFolderWorkspace({ id: 'fw-helper', name: 'Helper', executionHostId: hostId }),
      isActive: false,
      onOpen: () => {},
      fold: null
    })
  const groupRow = (hostId: ExecutionHostId) =>
    createElement(BotGroupRow, {
      group: stampBotGroupHost(hostId, group),
      home: makeFolderWorkspace({ id: 'fw-crew', name: 'Crew', executionHostId: hostId }),
      members: [],
      isActive: false,
      onOpen: () => {},
      onManageMembers: () => {},
      onDelete: () => {}
    })

  async function openMenu(row: ReactElement): Promise<void> {
    seed()
    await render(row)
    const surface = document.querySelector('[data-worktree-card-surface]')
    await act(async () =>
      surface?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 }))
    )
  }

  it.each([
    ['a bot', botRow],
    ['a group chat', groupRow]
  ])('say why %s has no Delete, and open the row that removes the server', async (_name, row) => {
    await openMenu(row(GONE))
    expect(isOff(menuItem('Delete'))).toBe(true)
    expect(document.body.textContent).toContain('Delete is off: gone box is not connected.')

    await act(async () => menuItem('Remove server in Settings')?.click())
    expect(useAppStore.getState().settingsNavigationTarget).toMatchObject({
      pane: 'servers',
      sectionId: 'gone'
    })
    expect(useAppStore.getState().activeView).toBe('settings')
  })

  it.each([
    ['a bot', botRow],
    ['a group chat', groupRow]
  ])('keep Delete for %s on a server that answers', async (_name, row) => {
    await openMenu(row(KEPT))
    expect(isOff(menuItem('Delete'))).toBe(false)
    expect(menuItem('Remove server')).toBeUndefined()
  })

  const onClose = vi.fn()
  const settingsOf = (hostId: ExecutionHostId) =>
    createElement(BotSettingsView, {
      bot: stampBotHost(hostId, bot),
      host: 'page',
      onExit: () => {},
      onDeleted: () => {}
    })
  const membersOf = (hostId: ExecutionHostId) =>
    createElement(BotGroupMembersDialog, { group: stampBotGroupHost(hostId, group), onClose })
  const button = (label: string): HTMLButtonElement | undefined =>
    [...document.querySelectorAll('button')].find((one) => one.textContent?.startsWith(label))

  it.each([
    ["a bot's settings", settingsOf, 0],
    ["a group chat's member dialog", membersOf, 1]
  ])('say it in %s too, and lead to the same row', async (_name, view, closes) => {
    onClose.mockClear()
    seed()
    await render(view(GONE))
    expect(button('Delete')?.disabled).toBe(true)
    expect(document.body.textContent).toContain('Delete is off: gone box is not connected.')

    await act(async () => button('Remove server in Settings')?.click())
    expect(onClose).toHaveBeenCalledTimes(closes)
    expect(useAppStore.getState().settingsNavigationTarget).toMatchObject({
      pane: 'servers',
      sectionId: 'gone'
    })
    expect(useAppStore.getState().activeView).toBe('settings')
  })

  it.each([
    ["a bot's settings", settingsOf],
    ["a group chat's member dialog", membersOf]
  ])('keep Delete in %s on a server that answers', async (_name, view) => {
    seed()
    await render(view(KEPT))
    expect(button('Delete')?.disabled).toBe(false)
    expect(button('Remove server')).toBeUndefined()
  })
})
