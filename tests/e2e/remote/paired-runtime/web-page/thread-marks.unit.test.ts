/** @vitest-environment happy-dom */
// BAD-2337 (FORK.md): a chat moved to Done on a server's web page is still Done after a reload. The
// page's own API, socket, store and Threads section, against a real server with the real thread calls.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { partialRuntimeStore } from '../../../../../src/main/runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../../../src/main/runtime/orca-runtime'
import { STATUS_METHODS } from '../../../../../src/main/runtime/rpc/methods/host-management/status'
import { THREAD_METHODS } from '../../../../../src/main/runtime/rpc/methods/threads/threads'
import { OrcaRuntimeRpcServer } from '../../../../../src/main/runtime/rpc/server/runtime-rpc'
import type { AppState } from '../../../../../src/renderer/src/store/types'

const CHAT = 'session-1'
const WORKSPACE = 'repo-1::/work/app'

let folder: string
let server: OrcaRuntimeRpcServer
let saved: Partial<PersistedUIState>
let close: (() => Promise<void>) | undefined

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  folder = mkdtempSync(join(tmpdir(), 'orca-web-thread-marks-'))
  saved = {}
  const store = partialRuntimeStore({
    getActivityMarkRecords: () => saved,
    updateUI: (updates) => {
      saved = { ...saved, ...updates }
    }
  })
  server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(store),
    userDataPath: folder,
    enableWebSocket: true,
    wsPort: 0,
    methods: [...STATUS_METHODS, ...THREAD_METHODS]
  })
  await server.start()
})

afterEach(async () => {
  await close?.()
  close = undefined
  await server.stop()
  window.localStorage.clear()
  rmSync(folder, { recursive: true, force: true })
})

/** Saves the pairing in the browser, as opening the server's link does. */
async function pair(): Promise<void> {
  const { parseWebPairingInput } =
    await import('../../../../../src/renderer/src/web/pairing/web-pairing')
  const environments =
    await import('../../../../../src/renderer/src/web/pairing/web-runtime-environment')
  const made = server.createPairingOffer({ address: '127.0.0.1', scope: 'runtime', name: 'Page' })
  const offer = made.available ? parseWebPairingInput(made.pairingUrl) : null
  if (!offer) {
    throw new Error('WebSocket pairing unavailable')
  }
  environments.saveStoredWebRuntimeEnvironment(
    environments.createStoredWebRuntimeEnvironment({ name: 'Server', offer })
  )
}

/** Loads the page anew: only what the browser and the server saved is left of the one before. */
async function load(): Promise<void> {
  await close?.()
  vi.resetModules()
  const { installWebPreloadApi } =
    await import('../../../../../src/renderer/src/web/web-preload-api')
  installWebPreloadApi()
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { TooltipProvider } = await import('../../../../../src/renderer/src/components/ui/tooltip')
  const { ConfirmationDialogContext } =
    await import('../../../../../src/renderer/src/lib/confirmation/confirmation-dialog-context')
  const { useAppStore } = await import('../../../../../src/renderer/src/store')
  const { default: SidebarThreads } =
    await import('../../../../../src/renderer/src/components/sidebar/threads/SidebarThreads')
  const { closeActiveRuntimeClients } =
    await import('../../../../../src/renderer/src/web/runtime/client/web-runtime-session')
  const environments = await window.api.runtimeEnvironments.list()
  const host = toRuntimeExecutionHostId(environments[0].id)
  const place = { id: WORKSPACE, repoId: 'repo-1', path: '/work/app', displayName: 'app' }
  const tab = { id: 'tab-1', contentType: 'agent-session', entityId: CHAT, groupId: 'group-1' }
  const state = {
    activeOrcaProfileId: 'profile-1',
    workspaceSessionReady: true,
    repos: [{ id: 'repo-1', path: '/work/app', displayName: 'app', executionHostId: host }],
    worktreesByRepo: { 'repo-1': [{ ...place, hostId: host }] },
    unifiedTabsByWorktree: {
      [WORKSPACE]: [
        {
          ...tab,
          agentSessionAgent: 'codex',
          worktreeId: WORKSPACE,
          createdAt: 1,
          executionHostId: host
        }
      ]
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields a thread row reads.
  useAppStore.setState(state as unknown as Partial<AppState>)
  useAppStore.getState().setRuntimeEnvironments(environments)
  const root: Root = createRoot(document.body.appendChild(document.createElement('div')))
  close = async () => {
    await act(async () => root.unmount())
    document.body.innerHTML = ''
    closeActiveRuntimeClients()
  }
  const section = createElement(SidebarThreads, {
    onOpen: () => {},
    visible: true,
    standalone: true,
    projectsCollapsed: false,
    projectsFirst: false
  })
  const confirmed = { value: async () => true }
  const app = createElement(ConfirmationDialogContext.Provider, confirmed, section)
  await act(async () => root.render(createElement(TooltipProvider, null, app)))
}

const labels = () =>
  [...document.querySelectorAll('button')].map((each) =>
    (each.getAttribute('aria-label') ?? each.textContent).trim()
  )

async function press(label: string): Promise<void> {
  const { act } = await import('react')
  const button = [...document.querySelectorAll('button')].find((each) =>
    (each.getAttribute('aria-label') ?? each.textContent).trim().startsWith(label)
  )
  expect(button, `${label} in ${labels().join(' | ')}`).toBeDefined()
  await act(async () => button?.click())
}

const serverSays = () => Object.values(saved.threadRecords ?? {}).map(({ choice }) => choice?.state)

it('keeps the Done mark of a chat over a reload of the web page, and takes it back from there', async () => {
  await pair()
  await load()
  await press('Move to Done')
  await vi.waitFor(() => expect(serverSays()).toEqual(['done']), { timeout: 5_000 })

  await load()
  await vi.waitFor(() => expect(labels().join()).not.toContain('Move to Done'), { timeout: 5_000 })
  await press('Done')
  await press('Reopen thread')
  await vi.waitFor(() => expect(serverSays()).toEqual(['open']), { timeout: 5_000 })
})
