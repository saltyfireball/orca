// Fork test (BAD-2285): a chat's browser command that goes to another computer says which permission mode
// the chat has, so that computer asks its person. The real orca CLI client, two real runtime servers over
// a real pairing, the real SSH bridge from the host's dispatcher to the desktop's, a real chat host and
// journal; only the browser commands themselves are stubs.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserTabInfo } from '#shared/browser/runtime/runtime-browser-contracts'
import { DesktopBrowserBridgeEvent } from '#shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { parsePairingCode } from '#shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '#shared/remote-runtime/pairing/paired-runtime-connection'
import { sendRemoteRuntimeRequestOnSocket } from '#shared/remote-runtime/requests/remote-runtime-request-socket'
import { removeTreeSync } from '#shared/file-write/windows-transient-lock-removal'
import { RuntimeClient } from '../../../cli/runtime/client'
import { CLI_CLIENT_CAPABILITIES } from '../../../cli/runtime/connection/websocket-transport'
import { executeDesktopBrowserBridgeRequest } from '../../browser/desktop-browser-bridge/desktop-browser-bridge-executor'
import {
  createDesktopBrowserBridgeRpcDispatcher,
  dispatchDesktopBrowserBridgeRpc
} from '../../browser/desktop-browser-bridge/desktop-browser-bridge-rpc-dispatcher'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  getDesktopBrowserBridgeRegistry,
  setDesktopBrowserBridgeHostEnabled
} from '../../runtime/desktop-browser-bridge/desktop-browser-bridge-registry'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { BROWSER_CORE_METHODS } from '../../runtime/rpc/methods/browser/browser-core'
import { BROWSER_EXTRA_METHODS } from '../../runtime/rpc/methods/browser/browser-extras'
import { FORK_BROWSER_TABS_METHODS } from '../../runtime/rpc/methods/fork/fork-browser-tabs'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { setForkCallerProcessRead } from '../pairing-person/caller-process-tree'
import {
  setForkPairingPersonConfirm,
  type PairingPersonAsk
} from '../pairing-person/pairing-person-gate'
import { resetForkBrowserTabs } from './browser-tab-grants'

const CHAT = '55555555-5555-4555-8555-555555555555'
const TYPED = { typedBy: { by: 'host' } } as const

let rig: QueuedMessageTestRig
let asks: PairingPersonAsk[]
let answer: boolean
let reached: string[]
let tabs: BrowserTabInfo[]
const servers: OrcaRuntimeRpcServer[] = []
const folders: string[] = []

const tab = (browserPageId: string, url: string, active = false): BrowserTabInfo => ({
  browserPageId,
  index: 0,
  url,
  title: browserPageId,
  active,
  worktreeId: 'wt-1'
})

/** One computer: its runtime, and its RPC server with the browser methods. */
async function computer(shownTabs: () => BrowserTabInfo[]) {
  const folder = mkdtempSync(join(tmpdir(), 'orca-browser-chat-word-'))
  folders.push(folder)
  const runtime = new OrcaRuntimeService()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only these two.
  vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue({
    getSettings: () => ({}),
    listAutomationRuns: () => []
  } as never)
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the caller only awaits it.
    undefined as never
  )
  vi.spyOn(runtime, 'browserTabList').mockImplementation(async () => ({ tabs: shownTabs() }))
  for (const name of ['browserClick', 'browserCookieGet'] as const) {
    vi.spyOn(runtime, name).mockImplementation(async (params: { page?: string }) => {
      reached.push(`${name} ${params.page ?? 'active'}`)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no test reads the reply.
      return {} as never
    })
  }
  vi.spyOn(runtime, 'browserTabCreate').mockImplementation(async ({ url }) => {
    tabs = [...tabs, tab('mine', url ?? 'about:blank')]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the page id is read.
    return { browserPageId: 'mine' } as never
  })
  const server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [
      ...STATUS_METHODS,
      ...BROWSER_CORE_METHODS,
      ...BROWSER_EXTRA_METHODS,
      ...FORK_BROWSER_TABS_METHODS
    ],
    userDataPath: folder,
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
  servers.push(server)
  return { runtime, server, folder }
}

/** The chat runs on `home`; `desk` has the window and the person's tabs. */
async function twoComputers() {
  const home = await computer(() => [])
  const desk = await computer(() => tabs)
  const offer = desk.server.createPairingOffer({
    address: '127.0.0.1',
    scope: 'runtime',
    name: 'Home'
  })
  if (!offer.available) {
    throw new Error('pairing unavailable')
  }
  const paired = async (method: string, params: Record<string, unknown> = {}): Promise<string> => {
    vi.stubEnv('ORCA_AGENT_SESSION_ID', CHAT)
    const cli = new RuntimeClient(home.folder, 20_000, offer.pairingUrl, null)
    return cli.call(method, params).then(
      () => 'ok',
      (error: Error) => error.message
    )
  }
  // Both computers are this one here: with no process to read, each is another computer to the other.
  setForkCallerProcessRead(async () => null)
  return { home, desk, paired, pairingUrl: offer.pairingUrl }
}

const fullAccess = async (): Promise<void> => {
  await rig.store.replaceSessionOptions({
    sessionId: CHAT,
    fence: rig.store.getRecord(CHAT)!.lease.runtimeFence,
    permissionMode: 'full-access',
    now: 1_700_000_000_000
  })
  rig.host.deps.adapter.runningPermissionMode = () => 'full-access'
}

beforeEach(async () => {
  for (const name of ['ORCA_TERMINAL_HANDLE', 'ORCA_PANE_KEY', 'ORCA_AGENT_LAUNCH_TOKEN']) {
    vi.stubEnv(name, '')
  }
  rig = await createQueuedMessageTestRig({ agent: 'claude', sessionId: CHAT })
  setStructuredAgentSessionHost(rig.host)
  tabs = [tab('person', 'https://bank.test/home', true)]
  asks = []
  reached = []
  answer = true
  setForkPairingPersonConfirm(async (ask) => {
    asks.push(ask)
    return answer
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()))
  setForkPairingPersonConfirm(null)
  setForkCallerProcessRead(null)
  setDesktopBrowserBridgeHostEnabled(false)
  setStructuredAgentSessionHost(null)
  resetForkBrowserTabs()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rig.dispose()
  folders.splice(0).forEach((folder) => removeTreeSync(folder))
})

it("asks for the cookies of a person's tab when a chat on Ask on a paired computer lists them", async () => {
  await rig.workingSend(TYPED)
  const { paired } = await twoComputers()
  answer = false
  expect(await paired('browser.cookie.get')).toMatch(/needs a person/)
  expect(reached).toEqual([])
  expect(asks).toMatchObject([
    { action: 'browser-tab', askedBy: expect.stringMatching(/on a paired computer$/) }
  ])
  expect(asks[0]?.target?.label).toBe('bank.test')

  answer = true
  expect(await paired('browser.cookie.get')).toBe('ok')
  expect(await paired('browser.click', { element: '@e1' })).toBe('ok')
  expect(asks).toHaveLength(2)
  // A tab that chat opened itself is its own, but not the cookies in it.
  expect(await paired('browser.tabCreate', { url: 'https://docs.test/' })).toBe('ok')
  expect(await paired('browser.click', { element: '@e1', page: 'mine' })).toBe('ok')
  expect(asks).toHaveLength(2)
})

it('refuses at once when no person started the turn there', async () => {
  await rig.workingSend({ internal: true })
  const { paired } = await twoComputers()
  expect(await paired('browser.cookie.get')).toMatch(/no person started this turn.*bank\.test/)
  expect(asks).toEqual([])
  expect(reached).toEqual([])
})

it('lets a chat on Full access there go on, and an older host that says nothing', async () => {
  await rig.workingSend({ internal: true })
  await fullAccess()
  const { paired, pairingUrl } = await twoComputers()
  expect(await paired('browser.cookie.get')).toBe('ok')
  const older = await sendRemoteRuntimeRequestOnSocket(
    pairedRuntimeConnectionFromOffer(parsePairingCode(pairingUrl)!),
    'browser.cookie.get',
    {},
    20_000,
    undefined,
    undefined,
    undefined,
    CLI_CLIENT_CAPABILITIES
  )
  expect(older.ok).toBe(true)
  expect(asks).toEqual([])
  expect(reached).toEqual(['browserCookieGet active', 'browserCookieGet active'])
})

it("asks for an SSH host's chat that uses this desktop as its browser, unless it says nothing", async () => {
  await rig.workingSend(TYPED)
  const { home, desk } = await twoComputers()
  const desktop = createDesktopBrowserBridgeRpcDispatcher(desk.runtime)
  let older = false
  let waits: number | undefined
  setDesktopBrowserBridgeHostEnabled(true)
  vi.spyOn(home.runtime.parts.browser.browserRpcRouting, 'workspaceIdOf').mockResolvedValue('wt-1')
  const registry = getDesktopBrowserBridgeRegistry(home.runtime)
  const caller = { pairedDeviceId: 'desk', connectionId: 'c1' }
  const attached = registry.attach({
    ...caller,
    peerKey: 'desk',
    capabilities: [],
    emit: (event) => {
      const { forkBrowserChat: _word, ...before } = JSON.parse(JSON.stringify(event))
      const got = DesktopBrowserBridgeEvent.parse(
        older ? before : JSON.parse(JSON.stringify(event))
      )
      if (got.type !== 'request') {
        return
      }
      waits = got.timeoutMs
      // One switch for the whole process: only the SSH host forwards.
      setDesktopBrowserBridgeHostEnabled(false)
      void executeDesktopBrowserBridgeRequest(got, {
        environmentId: 'env-1',
        targetId: 'ssh-1',
        hostLabel: 'builder',
        resolveWorkspace: async () => 'wt-1',
        worktreeIdForPage: () => null,
        markWorkspaceDriven: () => {},
        isHostBrowsingRouted: () => true,
        isGuestRoutedThroughHost: () => true,
        dispatch: (method, params) => dispatchDesktopBrowserBridgeRpc(desktop, method, params),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no file moves in this test.
        hostFiles: {} as never,
        audit: () => {}
      }).then((outcome) => {
        setDesktopBrowserBridgeHostEnabled(true)
        registry.settle(caller, {
          attachmentId: attached.attachmentId,
          requestId: got.requestId,
          ...outcome
        })
      })
    }
  })
  const click = async (): Promise<string> => {
    vi.stubEnv('ORCA_AGENT_SESSION_ID', CHAT)
    const cli = new RuntimeClient(home.folder, 20_000, null, null)
    return cli.call('browser.click', { element: '@e1', page: 'person' }).then(
      () => 'ok',
      (error: Error) => error.message
    )
  }
  answer = false
  expect(await click()).toMatch(/needs a person/)
  expect(asks[0]?.askedBy).toMatch(/on SSH host builder$/)
  expect(reached).toEqual([])
  expect(waits).toBeGreaterThan(120_000)
  older = true
  expect(await click()).toBe('ok')
  expect(asks).toHaveLength(1)
  older = false
  await fullAccess()
  expect(await click()).toBe('ok')
  expect(asks).toHaveLength(1)
})
