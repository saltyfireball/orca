import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getProjectIdentityKey } from '../../../../../src/shared/project/host-setup/project-host-setup-projection'
import type {
  MobileWorkspaceRepo,
  NewWorktreeModalProps
} from '../../../new-workspace/creation/forms/new-worktree-modal-types'
import * as Fork from './new-worktree-modal-hooks'

/** A stand-in holding only the fields the code under test reads. */
function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each stand-in carries every field the fork hooks and wrappers read; the rest of the type is never touched.
  return value as T
}

const calls: string[] = []
const seen: Record<string, unknown> = {}

vi.mock('react-native', () => ({}))
vi.mock('../server-setup/MobileForkServerSetup', () => ({
  useMobileForkServerRefresh: () => {
    calls.push('refresh')
    return { generation: 7, refresh: refreshServers }
  },
  useMobileForkServerSetup: (args: unknown) => {
    calls.push('setup')
    seen.setup = args
    return { items: [SETUP_ITEM], start: startSetup, status: 'setup-status' }
  }
}))
vi.mock('../batch-start/MobileForkBatchStart', () => ({
  useMobileForkBatchStart: (args: unknown) => {
    calls.push('batch')
    seen.batch = args
    return { toggle: 'batch-toggle', body: 'batch-body' }
  }
}))
vi.mock('../../../new-workspace/creation/runtime/use-new-workspace-repositories', () => ({
  useNewWorkspaceRepositories: (args: unknown) => {
    calls.push('repositories')
    seen.repositories = args
    return { ...STOCK, relist: () => {} }
  }
}))
vi.mock('../../../new-workspace/creation/forms/NewWorktreeFormSheet', () => ({
  NewWorktreeFormSheet: (props: unknown) => {
    seen.sheet = props
    return null
  }
}))
vi.mock('../../../new-workspace/creation/modal/NewWorktreeModalDrawers', () => ({
  NewWorktreeModalDrawers: (props: unknown) => {
    seen.drawers = props
    return null
  }
}))

const refreshServers = vi.fn()
const startSetup = vi.fn()
const SETUP_ITEM = { id: 'setup:server-a' }
const REPO = stub<MobileWorkspaceRepo>({
  id: 'repo-1',
  path: '/src/orca',
  displayName: 'orca',
  executionHostId: 'local'
})
const STOCK = {
  repos: [REPO],
  allRepos: [REPO],
  selectedRepo: REPO,
  serverRepos: new Map([['server-a', [REPO]]])
}
const desktop = { name: 'desktop' }
const repoClient = { name: 'repo' }
const PROPS = stub<NewWorktreeModalProps>({
  client: desktop,
  serverClients: new Map(),
  hostLabelById: new Map(),
  onClose: vi.fn()
})
const RUNTIME = { runtimeSettings: { mode: 'stock' } }
const AGENTS = stub<Parameters<typeof Fork.useModalFork>[4]>({
  picker: { options: [{ id: 'claude' }], selectedId: 'claude' },
  selectedAgent: { id: 'claude' }
})

type SheetProps = Omit<Parameters<typeof Fork.NewWorktreeFormSheet>[0], 'fork'>
type DrawerProps = Omit<Parameters<typeof Fork.NewWorktreeModalDrawers>[0], 'fork'>

let root: ReactTestRenderer | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  calls.length = 0
  for (const key of Object.keys(seen)) {
    delete seen[key]
  }
})

function renderModal(props: NewWorktreeModalProps, selectRepo = vi.fn()): Fork.ModalFork {
  let fork: Fork.ModalFork | null = null
  function Probe() {
    const repos = Fork.useNewWorkspaceRepositories({
      client: null,
      hostId: 'host-1',
      visible: true
    })
    fork = Fork.useModalFork(props, repos, stub(repoClient), RUNTIME, AGENTS, selectRepo)
    return null
  }
  act(() => {
    root = create(<Probe />)
  })
  return fork!
}

describe('NewWorktreeModal fork hooks (BAD-1650)', () => {
  it('runs the server refresh before the repositories and lists the servers again on its generation', () => {
    renderModal(PROPS)
    expect(calls).toEqual(['refresh', 'repositories', 'batch', 'setup'])
    expect(seen.repositories).toEqual({
      client: null,
      hostId: 'host-1',
      visible: true,
      serverGeneration: 7
    })
  })

  it('gives batch start the desktop and repo clients, the runtime settings and the agents', () => {
    renderModal(PROPS)
    expect(seen.batch).toEqual({
      hostClient: desktop,
      repoClient,
      selectedRepo: REPO,
      runtimeSettings: RUNTIME.runtimeSettings,
      agentOptions: AGENTS.picker.options,
      selectedAgent: AGENTS.selectedAgent,
      onClose: expect.any(Function)
    })
  })

  it('gives server setup the listed servers, the picked project and the reread, and picks a set-up repo without clearing its source', () => {
    const selectRepo = vi.fn()
    renderModal(PROPS, selectRepo)
    const setup = stub<Record<string, unknown> & { onSetUp: (repo: unknown) => void }>(seen.setup)
    expect(setup).toMatchObject({
      desktopClient: desktop,
      serverClients: PROPS.serverClients,
      listedServers: STOCK.serverRepos,
      hostLabelById: PROPS.hostLabelById,
      repos: STOCK.allRepos,
      selectedProjectId: getProjectIdentityKey(REPO),
      runtimeSettings: RUNTIME.runtimeSettings,
      refreshServers
    })
    setup.onSetUp(REPO)
    expect(selectRepo).toHaveBeenCalledWith(REPO, false)
  })

  it('a folder form shows no batch box, though its switch and the setup status stay', () => {
    const plain = renderModal(PROPS)
    expect(plain.sheet.forkBatchBody).toBe('batch-body')
    act(() => root?.unmount())
    const folder = renderModal(stub({ ...PROPS, folderLaunch: { name: 'f' } }))
    expect(folder.sheet.forkBatchBody).toBeNull()
    const toggle = stub<{ props: { children: unknown } }>(folder.sheet.forkBatchToggle)
    expect(toggle.props.children).toEqual(['setup-status', 'batch-toggle'])
  })

  it('the form sheet and drawers get the fork props on top of the stock ones', () => {
    const fork = renderModal(PROPS)
    const stockItem = { id: 'target:local' }
    act(() => {
      create(<Fork.NewWorktreeFormSheet {...stub<SheetProps>({ visible: true })} fork={fork} />)
      create(
        <Fork.NewWorktreeModalDrawers
          {...stub<DrawerProps>({ visible: true, runTargetPickerItems: [stockItem] })}
          fork={fork}
        />
      )
    })
    expect(seen.sheet).toEqual({ visible: true, ...fork.sheet })
    expect(seen.drawers).toEqual({
      visible: true,
      runTargetPickerItems: [stockItem, SETUP_ITEM],
      onForkServerSetup: startSetup
    })
  })
})
