// Fork test (BAD-2186): an agent's computer action that takes the foreground waits for a person, and
// is refused in a turn no person started. The CLI's real evidence, the real RPC dispatcher and
// methods, a real chat host and journal, and a forked child that reports what reached it.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const entry = vi.hoisted(() => ({ path: '' }))
vi.mock('../../worker-threads/forked-child-entry-path', () => ({
  getForkedChildEntryPath: () => entry.path
}))

import { OrchestrationRequestEvidence } from '../../../cli/orchestration/identity/orchestration-compatibility-envelope'
import { resolveRuntimeMethodTimeoutMs } from '../../../cli/runtime/connection/runtime-request-timeout'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { PAIRING_PERSON_CONFIRM_WAIT_MS } from '#shared/fork/pairing-person'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { COMPUTER_METHODS } from '../../runtime/rpc/methods/computer/computer'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { registerPty, unregisterPty } from '../../memory/pty-registry'
import { setForkCallerProcessRead } from '../pairing-person/caller-process-tree'
import {
  setForkPairingPersonConfirm,
  type PairingPersonAsk
} from '../pairing-person/pairing-person-gate'
import { forkNotePersonFirstMessage } from './chat-turn-starter'
import { resetForkComputerForeground } from './computer-foreground-person'

const CHAT = '44444444-4444-4444-8444-444444444444'
const APPS = [
  { name: 'Notes', bundleId: 'test.notes', pid: 41 },
  { name: 'Maps', bundleId: null, pid: 42 }
]
const TYPED = { typedBy: { by: 'host' } } as const
const CLICK = { app: 'Notes', x: 1, y: 1 }

let dir = ''
let log = ''
let rig: QueuedMessageTestRig
let runtime: OrcaRuntimeService
let asks: PairingPersonAsk[]

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'computer-foreground-'))
  log = join(dir, 'log')
  entry.path = join(dir, 'sidecar.cjs')
  writeFileSync(
    entry.path,
    `const fs = require('node:fs')
process.on('message', ({ id, method, params }) => {
  if (method !== 'listApps') fs.appendFileSync(${JSON.stringify(log)}, method + '\\n')
  const result = method === 'listApps' ? { apps: ${JSON.stringify(APPS)} } : { action: { path: 'echo' } }
  process.send({ id, ok: true, result })
})`
  )
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

beforeEach(async () => {
  writeFileSync(log, '')
  await openChat()
  runtime = new OrcaRuntimeService()
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the caller only awaits it.
    undefined as never
  )
  vi.spyOn(console, 'log').mockImplementation(() => {})
  asks = []
  answer(true)
})
afterEach(async () => {
  setForkPairingPersonConfirm(null)
  setForkCallerProcessRead(null)
  unregisterPty('pty-night')
  setStructuredAgentSessionHost(null)
  resetForkComputerForeground()
  vi.restoreAllMocks()
  await rig.dispose()
})

async function openChat(): Promise<void> {
  rig = await createQueuedMessageTestRig({ agent: 'claude', sessionId: CHAT })
  setStructuredAgentSessionHost(rig.host)
}

function answer(yes: boolean): void {
  setForkPairingPersonConfirm(async (ask) => {
    asks.push(ask)
    return yes
  })
}

const reached = () => readFileSync(log, 'utf8').split('\n').filter(Boolean)

/** One call as the CLI in that shell sends it. */
async function call(
  method: string,
  params: Record<string, unknown>,
  env: Record<string, string> = { ORCA_AGENT_SESSION_ID: CHAT },
  options: Parameters<RpcDispatcher['dispatch']>[1] = { caller: { kind: 'local-cli' } }
): Promise<string> {
  const evidence = new OrchestrationRequestEvidence(env).envelopeFor(method, {
    remote: false,
    mutation: true,
    requestId: undefined
  })
  const reply = await new RpcDispatcher({ runtime, methods: COMPUTER_METHODS }).dispatch(
    { id: '1', authToken: 'owner', method, params, ...evidence },
    options
  )
  return reply.ok ? 'ok' : reply.error.message
}

const REQUIRED: Record<string, Record<string, unknown>> = {
  'computer.getAppState': {},
  'computer.click': { x: 1, y: 1 },
  'computer.performSecondaryAction': { elementIndex: 1, action: 'open' },
  'computer.scroll': { x: 1, y: 1, direction: 'up' },
  'computer.drag': { fromX: 1, fromY: 1, toX: 2, toY: 2 },
  'computer.typeText': { text: 'a' },
  'computer.pressKey': { key: 'Return' },
  'computer.hotkey': { key: 'CmdOrCtrl+B' },
  'computer.pasteText': { text: 'a' },
  'computer.setValue': { elementIndex: 1, value: 'a' }
}

describe('a computer action that takes the foreground (BAD-2186)', () => {
  it('asks for every method that can, sends nothing on a no, and leaves background work alone', async () => {
    await rig.workingSend(TYPED)
    answer(false)
    const taking = COMPUTER_METHODS.filter(
      ({ params }) => params && 'shape' in params && 'restoreWindow' in Object(params.shape)
    ).map(({ name }) => name)
    expect(taking.toSorted()).toEqual(Object.keys(REQUIRED).toSorted())
    for (const [method, extra] of Object.entries(REQUIRED)) {
      const refused = await call(method, { app: 'Notes', ...extra, restoreWindow: true })
      expect(refused, method).toMatch(/needs a person/)
    }
    expect(await call('computer.launchApp', { app: 'Notes', activate: true })).toMatch(
      /needs a person/
    )
    expect(asks).toHaveLength(Object.keys(REQUIRED).length + 1)
    expect(reached()).toEqual([])

    for (const [method, extra] of Object.entries(REQUIRED)) {
      expect(await call(method, { app: 'Notes', ...extra }), method).toBe('ok')
    }
    expect(await call('computer.launchApp', { app: 'Notes' })).toBe('ok')
    expect(asks).toHaveLength(Object.keys(REQUIRED).length + 1)
  })

  it('remembers an Allow for that app in that chat, however the app is named', async () => {
    await rig.workingSend(TYPED)
    const first = { ...CLICK, restoreWindow: true }
    expect(
      await Promise.all([call('computer.click', first), call('computer.click', first)])
    ).toEqual(['ok', 'ok'])
    for (const app of ['notes', 'pid:41', 'test.notes']) {
      expect(await call('computer.click', { ...first, app })).toBe('ok')
    }
    expect(asks.map((ask) => [ask.action, ask.target?.label])).toEqual([
      ['computer-foreground', 'Notes']
    ])
    await call('computer.click', { ...first, app: 'Maps' })
    expect(asks.map((ask) => ask.target?.label)).toEqual(['Notes', 'Maps'])
    // Not running, so Orca cannot tell which app it is: asked each time.
    await call('computer.click', { ...first, app: 'Paint' })
    await call('computer.click', { ...first, app: 'Paint' })
    expect(asks.map((ask) => ask.target?.label).slice(2)).toEqual(['"Paint"', '"Paint"'])
  })

  it.each([
    ["Orca's own continue", { internal: true }],
    ["another agent's CLI", { typedBy: { by: 'agent' } }]
  ] as const)('refuses a turn started by %s, even after an Allow', async (_who, opener) => {
    await rig.workingSend(TYPED)
    await call('computer.click', { ...CLICK, restoreWindow: true })
    expect(asks).toHaveLength(1)
    // The same chat, whose newest turn this opener started.
    await rig.dispose()
    await openChat()
    await rig.workingSend(opener)
    const before = reached().length
    expect(await call('computer.click', { ...CLICK, restoreWindow: true })).toMatch(
      /no person started this turn/
    )
    expect(asks).toHaveLength(1)
    expect(reached()).toHaveLength(before)
    expect(await call('computer.click', CLICK)).toBe('ok')
  })

  it("takes a person's first message of a new chat, which carries no stamp, as theirs", async () => {
    const id = await rig.workingSend()
    expect(await call('computer.click', { ...CLICK, restoreWindow: true })).toMatch(
      /no person started this turn/
    )
    forkNotePersonFirstMessage({ caller: { kind: 'local-cli' } }, id)
    expect(await call('computer.click', { ...CLICK, restoreWindow: true })).toMatch(
      /no person started this turn/
    )
    forkNotePersonFirstMessage({ caller: { kind: 'desktop' } }, id)
    expect(await call('computer.click', { ...CLICK, restoreWindow: true })).toBe('ok')
    expect(asks).toHaveLength(1)
  })

  it("asks a terminal's agent and a paired computer every time, and never a person", async () => {
    const terminal = { ORCA_TERMINAL_HANDLE: 'term_1' }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only isRunningAgent.
    vi.spyOn(runtime.parts.agents, 'getTerminalAgentStatus').mockResolvedValue({
      isRunningAgent: true
    } as never)
    const dispatch = vi.fn((): unknown => undefined)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only this lookup.
    vi.spyOn(runtime.parts.orchestration, 'getOrchestrationDb').mockReturnValue({
      dispatchLookup: { getActiveDispatchForTerminal: dispatch }
    } as never)
    const first = { ...CLICK, restoreWindow: true }
    expect(await call('computer.click', first, terminal)).toBe('ok')
    expect(await call('computer.click', first, terminal)).toBe('ok')
    expect(asks).toHaveLength(2)
    dispatch.mockReturnValue({ id: 'work' })
    expect(await call('computer.click', first, terminal)).toMatch(/no person started this turn/)

    await call(
      'computer.click',
      first,
      {},
      {
        caller: { kind: 'paired-device', deviceId: 'pc-1', agent: true },
        clientKind: 'runtime'
      }
    )
    expect(asks).toHaveLength(3)
    expect(await call('computer.click', first, {})).toBe('ok')
    expect(await call('computer.click', first, {}, { caller: { kind: 'desktop' } })).toBe('ok')
    expect(asks).toHaveLength(3)
  })

  it('refuses a terminal whose automation run no person started, and asks in one a person did (BAD-2332)', async () => {
    const rows: Record<number, { ppid: number; command: string }> = {
      900: { ppid: 800, command: 'orca computer click' },
      800: { ppid: 700, command: 'claude --dangerously-skip-permissions' },
      700: { ppid: 1, command: 'bash' }
    }
    setForkCallerProcessRead(async (pid) => rows[pid] ?? null)
    registerPty({ ptyId: 'pty-night', worktreeId: 'w', sessionId: null, paneKey: null, pid: 700 })
    vi.spyOn(runtime.parts.records, 'ptyRecordOf').mockImplementation(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only the id.
      (ptyId) => ({ ptyId }) as never
    )
    let trigger: AutomationRun['trigger'] = 'scheduled'
    vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue({
      listAutomationRuns: () => [
        { id: 'run', trigger, status: 'dispatched', terminalPtyId: 'pty-night', createdAt: 1 }
      ]
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only the runs.
    } as never)
    const inTerminal = (params: object) =>
      call(
        'computer.click',
        { ...CLICK, ...params },
        {},
        {
          caller: { kind: 'local-cli' },
          forkSocketCallerPid: 900,
          forkSocketPeerPid: async () => 900
        }
      )
    expect(await inTerminal({ restoreWindow: true })).toMatch(
      /no person started this turn.*automation run/
    )
    expect(asks).toEqual([])
    expect(reached()).toEqual([])
    expect(await inTerminal({})).toBe('ok')

    trigger = 'manual'
    answer(false)
    expect(await inTerminal({ restoreWindow: true })).toMatch(/needs a person/)
    expect(asks).toHaveLength(1)
  })

  it("gives the CLI longer than the person's answer may take", () => {
    const wait = (params: object) => resolveRuntimeMethodTimeoutMs('computer.click', params, 60_000)
    expect(wait({ restoreWindow: true })).toBeGreaterThan(PAIRING_PERSON_CONFIRM_WAIT_MS + 30_000)
    expect(wait({})).toBe(60_000)
  })
})
