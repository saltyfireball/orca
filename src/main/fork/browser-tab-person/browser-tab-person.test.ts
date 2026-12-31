// Fork test (BAD-2240): an agent waits for a person before it uses a tab they opened or reads
// cookies. The CLI's real evidence, the real RPC dispatcher and methods, a real chat host and journal;
// only the browser commands themselves are stubs.
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationRequestEvidence } from '../../../cli/orchestration/identity/orchestration-compatibility-envelope'
import {
  forkWithPersonsAnswer,
  resolveRuntimeMethodTimeoutMs
} from '../../../cli/runtime/connection/runtime-request-timeout'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { BrowserTabInfo } from '#shared/browser/runtime/runtime-browser-contracts'
import { PAIRING_PERSON_CONFIRM_WAIT_MS } from '#shared/fork/pairing-person'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RpcCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { BROWSER_CORE_METHODS } from '../../runtime/rpc/methods/browser/browser-core'
import { BROWSER_EXTRA_METHODS } from '../../runtime/rpc/methods/browser/browser-extras'
import { BROWSER_SCREENCAST_METHODS } from '../../runtime/rpc/methods/browser/browser-screencast'
import { FORK_BROWSER_TABS_METHODS } from '../../runtime/rpc/methods/fork/fork-browser-tabs'
import { registerPty, unregisterPty } from '../../memory/pty-registry'
import { forkNoteManualRun } from '../automation-run-caller/manual-run-caller'
import { setForkCallerProcessRead } from '../pairing-person/caller-process-tree'
import {
  setForkPairingPersonConfirm,
  type PairingPersonAsk
} from '../pairing-person/pairing-person-gate'
import { resetForkBrowserTabs } from './browser-tab-grants'
import { forkSameComputerPeer } from './same-computer-peer'

const CHAT = '55555555-5555-4555-8555-555555555555'
const TYPED = { typedBy: { by: 'host' } } as const
const METHODS = [
  ...BROWSER_CORE_METHODS,
  ...BROWSER_EXTRA_METHODS,
  ...BROWSER_SCREENCAST_METHODS,
  ...FORK_BROWSER_TABS_METHODS
]
const PAIRED = { kind: 'paired-device', deviceId: 'pc-1', agent: true } as const

let rig: QueuedMessageTestRig
let runtime: OrcaRuntimeService
let tabs: BrowserTabInfo[]
let asks: PairingPersonAsk[]
let reached: string[]
let settings: Record<string, unknown>
let runs: Partial<AutomationRun>[]
let child: ChildProcess | null = null

function tab(browserPageId: string, url: string, active = false): BrowserTabInfo {
  return { browserPageId, index: 0, url, title: browserPageId, active, worktreeId: 'other' }
}

beforeEach(async () => {
  rig = await createQueuedMessageTestRig({ agent: 'claude', sessionId: CHAT })
  setStructuredAgentSessionHost(rig.host)
  tabs = [tab('person', 'https://bank.test/home', true), tab('mail', 'https://mail.test/')]
  asks = []
  reached = []
  settings = {}
  runs = []
  runtime = new OrcaRuntimeService()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only these two.
  vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue({
    getSettings: () => settings,
    listAutomationRuns: () => runs
  } as never)
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the caller only awaits it.
    undefined as never
  )
  vi.spyOn(runtime, 'browserTabList').mockImplementation(async () => ({ tabs }))
  for (const name of ['browserClick', 'browserCookieGet', 'browserExec'] as const) {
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
  vi.spyOn(console, 'log').mockImplementation(() => {})
  answer(true)
})
afterEach(async () => {
  child?.kill()
  child = null
  setForkPairingPersonConfirm(null)
  setForkCallerProcessRead(null)
  unregisterPty('pty-night')
  setStructuredAgentSessionHost(null)
  resetForkBrowserTabs()
  vi.restoreAllMocks()
  await rig.dispose()
})

function answer(yes: boolean): void {
  setForkPairingPersonConfirm(async (ask) => {
    asks.push(ask)
    return yes
  })
}

const sites = () => asks.map((ask) => ask.target?.label)

function requestOf(method: string, params: Record<string, unknown>, env: Record<string, string>) {
  const evidence = new OrchestrationRequestEvidence(env).envelopeFor(method, {
    remote: false,
    mutation: true,
    requestId: undefined
  })
  return { id: '1', authToken: 'owner', method, params, ...evidence }
}

/** One call as the CLI in that chat's shell sends it. */
async function reply(
  method: string,
  params: Record<string, unknown>,
  options: Parameters<RpcDispatcher['dispatch']>[1] = { caller: { kind: 'local-cli' } },
  env: Record<string, string> = { ORCA_AGENT_SESSION_ID: CHAT }
) {
  return new RpcDispatcher({ runtime, methods: METHODS }).dispatch(
    requestOf(method, params, env),
    options
  )
}
async function call(...args: Parameters<typeof reply>): Promise<string> {
  const answered = await reply(...args)
  return answered.ok ? 'ok' : answered.error.message
}

const click = (page?: string) =>
  call('browser.click', { element: '@e1', ...(page ? { page } : {}) })

describe('an agent in a tab a person opened (BAD-2240)', () => {
  it('asks with the name of the site before a click or a cookie read, and sends nothing on a no', async () => {
    await rig.workingSend(TYPED)
    answer(false)
    expect(await click()).toMatch(/needs a person/)
    expect(await call('browser.cookie.get', {})).toMatch(/needs a person/)
    expect(await call('browser.cookie.get', { url: 'https://mail.test/' })).toMatch(
      /needs a person/
    )
    expect(await call('browser.exec', { command: 'cookies get' })).toMatch(/needs a person/)
    expect(sites()).toEqual(['bank.test', 'bank.test', 'bank.test and mail.test', 'bank.test'])
    expect(asks.every((ask) => ask.action === 'browser-tab')).toBe(true)
    expect(reached).toEqual([])
  })

  it('lets a yes count for that site alone, on the page that was asked about, until taken back', async () => {
    await rig.workingSend(TYPED)
    expect(await Promise.all([click(), click()])).toEqual(['ok', 'ok'])
    expect(await call('browser.cookie.get', {})).toBe('ok')
    expect(sites()).toEqual(['bank.test'])
    expect(reached.slice(0, 2)).toEqual(['browserClick person', 'browserClick person'])
    await click('mail')
    expect(sites()).toEqual(['bank.test', 'mail.test'])

    const desktop = { caller: { kind: 'desktop' } } as const
    const listed = await reply('fork.browserTabs.allowed', {}, desktop)
    expect(listed).toMatchObject({
      ok: true,
      result: { grants: [{ site: 'mail.test' }, { site: 'bank.test' }] }
    })
    const { grants } = Object(listed).result
    expect(await call('fork.browserTabs.forget', { id: grants[1].id }, desktop)).toBe('ok')
    await click('person')
    await click('mail')
    expect(sites()).toEqual(['bank.test', 'mail.test', 'bank.test'])
  })

  it('asks again when the page went to another site while the question waited', async () => {
    await rig.workingSend(TYPED)
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      tabs = [tab('person', 'https://pay.test/', true)]
      return asks.length === 1
    })
    expect(await click()).toMatch(/needs a person/)
    expect(sites()).toEqual(['bank.test', 'pay.test'])
    expect(reached).toEqual([])
  })

  it('streams the tab that was asked about, not the one active after the answer (BAD-2298)', async () => {
    await rig.workingSend(TYPED)
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      tabs = [tab('person', 'https://bank.test/home'), tab('mail', 'https://mail.test/', true)]
      return true
    })
    const stream = vi.spyOn(runtime, 'browserScreencast').mockResolvedValue(undefined)
    await new RpcDispatcher({ runtime, methods: METHODS }).dispatchStreaming(
      requestOf('browser.screencast', { quality: 40 }, { ORCA_AGENT_SESSION_ID: CHAT }),
      () => {},
      { caller: { kind: 'local-cli' } }
    )
    expect(sites()).toEqual(['bank.test'])
    expect(stream.mock.calls[0]?.[0]).toMatchObject({ page: 'person', quality: 40 })
  })

  it('leaves a tab the agent opened alone, but not the cookies in it', async () => {
    await rig.workingSend(TYPED)
    expect(await call('browser.tabCreate', { url: 'https://docs.test/' })).toBe('ok')
    expect(await click('mine')).toBe('ok')
    // A popup of that tab is the agent's too.
    tabs = [...tabs, { ...tab('popup', 'https://login.test/'), openerBrowserPageId: 'mine' }]
    expect(await click('popup')).toBe('ok')
    expect(asks).toEqual([])
    expect(await call('browser.cookie.get', { page: 'mine' })).toBe('ok')
    expect(sites()).toEqual(['docs.test'])
  })

  it('refuses a turn no person started, and says what to do', async () => {
    await rig.workingSend({ internal: true })
    expect(await click()).toMatch(/no person started this turn.*bank\.test.*orca tab create/)
    expect(await call('browser.cookie.get', {})).toMatch(/no person started this turn/)
    expect(asks).toEqual([])
    expect(reached).toEqual([])
    settings = { forkBrowserTabAsk: false }
    expect(await click()).toBe('ok')
  })

  it('neither asks nor refuses a chat on Full access', async () => {
    await rig.workingSend({ internal: true })
    await rig.store.replaceSessionOptions({
      sessionId: CHAT,
      fence: rig.store.getRecord(CHAT)!.lease.runtimeFence,
      permissionMode: 'full-access',
      now: 1_700_000_000_000
    })
    // The running agent was started in another mode, so the switch does not hold yet.
    rig.host.deps.adapter.runningPermissionMode = () => 'ask'
    expect(await click()).toMatch(/no person started this turn/)
    rig.host.deps.adapter.runningPermissionMode = () => 'full-access'
    expect(await click()).toBe('ok')
    expect(await call('browser.cookie.get', {})).toBe('ok')
    expect(asks).toEqual([])
  })

  it('refuses a terminal whose automation run no person started, and asks in one a person did (BAD-2298)', async () => {
    const rows: Record<number, { ppid: number; command: string }> = {
      900: { ppid: 800, command: 'orca browser click' },
      800: { ppid: 700, command: 'claude' },
      700: { ppid: 1, command: 'bash' }
    }
    setForkCallerProcessRead(async (pid) => rows[pid] ?? null)
    registerPty({ ptyId: 'pty-night', worktreeId: 'w', sessionId: null, paneKey: null, pid: 700 })
    vi.spyOn(runtime.parts.records, 'paneOfPty').mockReturnValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the pane key is read.
      { paneKey: 'tab:pane' } as never
    )
    let launchConfig = { agentArgs: '', agentEnv: {} }
    vi.spyOn(runtime.parts.records, 'ptyRecordOf').mockImplementation(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only these fields.
      (ptyId) => ({ ptyId, worktreeId: 'w', launchAgent: 'claude', launchConfig }) as never
    )
    const from = {
      caller: { kind: 'local-cli' },
      forkSocketCallerPid: 900,
      forkSocketPeerPid: async () => 900
    } as const
    const inTerminal = () => call('browser.click', { element: '@e1' }, from, {})
    const run = (
      id: string,
      trigger: AutomationRun['trigger'],
      more: Partial<AutomationRun> = {}
    ) =>
      ({
        id,
        trigger,
        status: 'dispatched',
        terminalPtyId: 'pty-night',
        createdAt: 1,
        ...more
      }) as const
    answer(false)
    for (const unattended of [
      run('night', 'scheduled'),
      run('event', 'event'),
      run('by-pane', 'scheduled', { terminalPtyId: null, terminalPaneKey: 'tab:pane' }),
      run('by-chat', 'manual', { startedBy: { sessionId: CHAT } })
    ]) {
      runs = [unattended]
      expect(await inTerminal(), unattended.id).toMatch(/no person started this turn.*bank\.test/)
    }
    forkNoteManualRun('an agent', { id: 'by-terminal' })
    runs = [run('by-terminal', 'manual')]
    expect(await inTerminal()).toMatch(/no person started this turn/)
    expect(asks).toEqual([])

    forkNoteManualRun(null, { id: 'by-person' })
    for (const attended of [
      run('by-person', 'manual'),
      run('over', 'scheduled', { status: 'completed' }),
      run('elsewhere', 'scheduled', { terminalPtyId: 'pty-other' })
    ]) {
      runs = [attended]
      expect(await inTerminal(), attended.id).toMatch(/needs a person/)
    }
    expect(asks).toHaveLength(3)

    runs = [run('night', 'scheduled')]
    launchConfig = { agentArgs: '--dangerously-skip-permissions', agentEnv: {} }
    expect(await inTerminal()).toBe('ok')
    expect(asks).toHaveLength(3)
  })

  it("knows an agent outside Orca's chats and terminals by its process", async () => {
    const rows: Record<number, { ppid: number; command: string }> = {
      900: { ppid: 800, command: 'orca browser click' },
      800: { ppid: 1, command: 'claude' },
      901: { ppid: 801, command: 'orca browser click' },
      801: { ppid: 1, command: 'claude' }
    }
    setForkCallerProcessRead(async (pid) => rows[pid] ?? null)
    const from = (pid: number) =>
      ({
        caller: { kind: 'local-cli' },
        forkSocketCallerPid: pid,
        forkSocketPeerPid: async () => pid
      }) as const
    const params = { element: '@e1' }
    expect(await call('browser.click', params, from(900), {})).toBe('ok')
    expect(await call('browser.click', params, from(900), {})).toBe('ok')
    expect(sites()).toEqual(['bank.test'])
    await call('browser.tabCreate', { url: 'https://docs.test/' }, from(900), {})
    expect(await call('browser.click', { ...params, page: 'mine' }, from(900), {})).toBe('ok')
    expect(asks).toHaveLength(1)
    await call('browser.click', { ...params, page: 'mine' }, from(901), {})
    expect(sites()).toEqual(['bank.test', 'docs.test'])
  })

  it.skipIf(process.platform === 'win32')(
    "asks a chat of this computer that names it as a paired one, and not another computer's",
    async () => {
      await rig.workingSend(TYPED)
      answer(false)
      const server = createServer()
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      const { port } = Object(server.address())
      const connected = once(server, 'connection')
      child = spawn(process.execPath, ['-e', `require('node:net').connect(${port}, '127.0.0.1')`])
      const [socket] = await connected
      const own = { caller: PAIRED, clientKind: 'runtime' } as const
      const params = { element: '@e1' }
      expect(
        await call('browser.click', params, { ...own, forkSameComputerPort: socket.remotePort })
      ).toMatch(/needs a person/)
      expect(sites()).toEqual(['bank.test'])
      expect(await call('browser.click', params, own)).toBe('ok')
      expect(asks).toHaveLength(1)
      socket.destroy()
      server.close()
    }
  )

  it('marks only a paired computer, over its own connection, as one that may be this computer', () => {
    const socket = (transport: string) => {
      const peer = { transport: { transport, forkSameComputerPort: 5 } }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the transport is read.
      return peer as Parameters<typeof forkSameComputerPeer>[0]
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the kind is read.
    const scope = (kind: string) => ({ kind }) as RpcCallerScope
    expect(forkSameComputerPeer(socket('direct'), scope('runtime-paired'))).toEqual({
      forkSameComputerPort: 5
    })
    expect(forkSameComputerPeer(socket('direct'), scope('bot-share'))).toEqual({})
    expect(forkSameComputerPeer(socket('direct'), scope('mobile'))).toEqual({})
    expect(forkSameComputerPeer(socket('relay'), scope('runtime-paired'))).toEqual({})
  })

  it("gives the CLI longer than the person's answer may take", () => {
    const least = PAIRING_PERSON_CONFIRM_WAIT_MS + 30_000
    expect(resolveRuntimeMethodTimeoutMs('browser.click', {}, 60_000)).toBeGreaterThan(least)
    expect(forkWithPersonsAnswer('browser.goto', 60_000)).toBeGreaterThan(least)
    expect(forkWithPersonsAnswer('browser.tabList', 60_000)).toBe(60_000)
  })
})
