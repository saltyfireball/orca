// BAD-1484: `orca inbox pause --resume` and `orca inbox answer` on a row an agent guard paused lift
// that pause, so from an agent's shell they wait for a person, as `orca guards resume` does since
// BAD-1443; an agent's answer is marked as the agent's and starts no turn under Pause all. Through
// the real CLI handlers, the runtime socket with the host's owner token, the RPC admission, the
// fork.idleRecovery methods, the Decision inbox service and its answer send, and the real Pause all
// switch in a temporary data folder; only the guard service and the chat port are in memory.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../shared/app-lifecycle/app-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAppEnvironment: () => ({
    getPath: () => paths.userData,
    getAppPath: () => paths.userData,
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }),
  hasAppEnvironment: () => paths.userData !== ''
}))

const guard = vi.hoisted(() => ({ paused: new Set<string>() }))
vi.mock('../agent-guards/agent-guards-service', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  forkAgentGuardEntries: () =>
    [...guard.paused].map((id) => ({
      id,
      kind: 'chat',
      agent: 'claude',
      title: 'Build fixer',
      worktreeId: null,
      state: 'paused',
      reason: 'loop',
      since: 1000,
      repeats: 6
    })),
  forkAgentGuardIsPaused: (id: string) => guard.paused.has(id),
  forkAgentGuardResumeIfPaused: async (id: string) => guard.paused.delete(id)
}))

const chat = vi.hoisted(() => ({
  sent: [] as { sessionId: string; text: string; body?: unknown }[]
}))
vi.mock('../idle-recovery/idle-recovery-ports', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  idleRecoveryPorts: () => ({
    chat: {
      read: () => ({ fence: 1, loaded: true, inTurn: false }),
      send: async (
        sessionId: string,
        text: string,
        _fence: number,
        _idle: unknown,
        body: unknown
      ) => {
        chat.sent.push({ sessionId, text, body })
        return 'accepted'
      }
    },
    terminal: { bind: () => null, refusal: async () => null, send: async () => 'refused' }
  })
}))

import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { FORK_IDLE_RECOVERY_RPC_METHODS } from '../../runtime/rpc/methods/fork/fork-idle-recovery'
import { RuntimeClient } from '../../../cli/runtime/client'
import { FORK_INBOX_HANDLERS } from '../../../cli/fork/inbox-handlers'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from '../pause-all/pause-all-state'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'
import { startForkIdleRecovery } from '../idle-recovery/idle-recovery-service'
import { idleRecoveryStatePath } from '../idle-recovery/idle-recovery-state'
import { registerForkInboxSource } from '../idle-recovery/idle-recovery-sources'
import { IDLE_RECOVERY_STATE_VERSION } from '../../../shared/fork/idle-recovery'

const ROW = 'chat-loop-1'
let runtime: OrcaRuntimeService
let server: OrcaRuntimeRpcServer

beforeEach(async () => {
  paths.userData = mkdtempSync(join(tmpdir(), 'orca-inbox-person-'))
  resetForkPauseAllCacheForTests()
  runtime = new OrcaRuntimeService()
  server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...FORK_IDLE_RECOVERY_RPC_METHODS],
    userDataPath: paths.userData,
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
  // The test itself may run inside an agent: start from a person's plain shell.
  for (const name of [...PAIRING_AGENT_ENV_MARKERS, 'ORCA_TERMINAL_HANDLE']) {
    vi.stubEnv(name, '')
  }
  vi.spyOn(console, 'log').mockImplementation(() => {})
  guard.paused = new Set([ROW])
  chat.sent = []
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await server.stop()
  resetForkPauseAllCacheForTests()
  rmSync(paths.userData, { recursive: true, force: true })
  paths.userData = ''
})

const cli = (flags: [string, string | boolean][]) => ({
  client: new RuntimeClient(paths.userData, 10_000, null, null),
  flags: new Map<string, string | boolean>(flags),
  cwd: paths.userData,
  json: true
})

const resume = () =>
  FORK_INBOX_HANDLERS['inbox pause'](
    cli([
      ['id', ROW],
      ['resume', true]
    ])
  )
const answer = (text = 'try the other fix') =>
  FORK_INBOX_HANDLERS['inbox answer'](
    cli([
      ['id', ROW],
      ['text', text]
    ])
  )

const stillPaused = () => {
  expect(guard.paused.has(ROW)).toBe(true)
  expect(chat.sent).toEqual([])
}

describe("orca inbox on a guard's row needs a person (BAD-1484)", () => {
  it("refuses an agent's resume and answer on a host with no window, and sends nothing", async () => {
    vi.stubEnv('CODEX_THREAD_ID', 'thread-1')
    await expect(resume()).rejects.toThrow(
      /lifting a guard pause needs a person, and an agent \(its shell has CODEX_THREAD_ID set\) asked/
    )
    await expect(answer()).rejects.toThrow(/lifting a guard pause needs a person/)
    stillPaused()
    // Listing stays open to an agent.
    await FORK_INBOX_HANDLERS['inbox list'](cli([]))
  })

  it('refuses when the person says no, and asks with the row', async () => {
    vi.stubEnv('CLAUDECODE', '1')
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return false
    })
    await expect(resume()).rejects.toThrow(/needs a person/)
    await expect(answer()).rejects.toThrow(/needs a person/)
    stillPaused()
    expect(asks.map((ask) => ask.action)).toEqual(['guard-resume', 'guard-resume'])
    expect(asks[0]!.detail).toContain(ROW)
  })

  it("sends an agent's answer as the agent's once the person allows it", async () => {
    vi.stubEnv('CLAUDECODE', '1')
    setForkPairingPersonConfirm(async () => true)
    await answer()
    expect(guard.paused.has(ROW)).toBe(false)
    expect(chat.sent).toHaveLength(1)
    const body = chat.sent[0]!.body as { from?: { kind: string }; blocks: { text: string }[] }
    expect(body.from?.kind).toBe('agent')
    expect(body.blocks[0]!.text).toMatch(
      /^\[Sent by another agent \(.+\) with orca inbox answer\. Your user did not write this message\.\]\n\ntry the other fix$/
    )
  })

  it("starts no turn from an agent's answer under Pause all", async () => {
    await writeForkPauseAll(true, { by: 'test' })
    vi.stubEnv('CLAUDECODE', '1')
    const confirm = vi.fn(async () => true)
    setForkPairingPersonConfirm(confirm)
    await expect(answer()).rejects.toThrow(/Pause all is on/)
    stillPaused()
    expect(confirm).not.toHaveBeenCalled()
  })

  it("answers and resumes at once from a person's own terminal, as the person's", async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    await answer('go on')
    expect(guard.paused.has(ROW)).toBe(false)
    expect(chat.sent).toEqual([{ sessionId: ROW, text: 'go on', body: undefined }])
    guard.paused.add(ROW)
    await resume()
    expect(guard.paused.has(ROW)).toBe(false)
    expect(confirm).not.toHaveBeenCalled()
  })
})

describe('fork.idleRecovery from the window and a phone (BAD-1484)', () => {
  const dispatch = (
    method: string,
    params: Record<string, unknown>,
    options: Parameters<RpcDispatcher['dispatch']>[1]
  ) =>
    new RpcDispatcher({ runtime, methods: FORK_IDLE_RECOVERY_RPC_METHODS }).dispatch(
      { id: '1', authToken: 'owner', method, params },
      options
    )

  it('resumes and answers at once', async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    const phone = await dispatch(
      'fork.idleRecovery.answer',
      { chatId: ROW, text: 'from the phone' },
      { caller: { kind: 'paired-device', deviceId: 'phone-1' }, clientKind: 'mobile' }
    )
    expect(phone.ok).toBe(true)
    guard.paused.add(ROW)
    const window = await dispatch(
      'fork.idleRecovery.pause',
      { chatId: ROW, paused: false },
      { caller: { kind: 'desktop' } }
    )
    expect(window.ok).toBe(true)
    expect(guard.paused.has(ROW)).toBe(false)
    expect(chat.sent.map((sent) => sent.text)).toEqual(['from the phone'])
    expect(confirm).not.toHaveBeenCalled()
  })

  it("refuses a paired computer's agent CLI", async () => {
    const response = await dispatch(
      'fork.idleRecovery.pause',
      { chatId: ROW, paused: false, callerAgentMarker: 'CLAUDECODE' },
      { caller: { kind: 'paired-device', deviceId: 'device-1', agent: true } }
    )
    expect(response.ok).toBe(false)
    expect(JSON.stringify(response)).toMatch(/an agent on a paired computer/)
    stillPaused()
  })
})

// BAD-1584: a pause a person set in the Decision inbox keeps a chat out of the idle sweep, so an
// agent's resume of it waits for a person too, whoever set the pause; an agent's pause goes at once.
describe('orca inbox pause on a chat a person paused (BAD-1584)', () => {
  const PERSON_ROW = 'chat-person-1'
  let settings: Record<string, unknown>

  beforeEach(() => {
    guard.paused = new Set()
    // A stalled chat the inbox lists; the service reads this file once per process.
    const row = {
      fingerprint: 'f1',
      verdict: 'stalled',
      question: '',
      since: 1000,
      wakes: 0,
      wakeAt: null,
      listed: true,
      kind: 'chat',
      agent: 'claude',
      title: 'Docs writer'
    }
    writeFileSync(
      idleRecoveryStatePath(),
      JSON.stringify({ version: IDLE_RECOVERY_STATE_VERSION, chats: { [PERSON_ROW]: row } })
    )
    settings = { forkIdleSweepMode: 'inbox', forkIdleSweepPaused: [PERSON_ROW] }
    startForkIdleRecovery(() => settings, {
      store: () => ({
        getSettings: () => settings,
        updateSettings: (updates) => {
          settings = { ...settings, ...updates }
        }
      })
    })
  })

  const inboxPause = (resume: boolean) =>
    FORK_INBOX_HANDLERS['inbox pause'](
      cli([['id', PERSON_ROW], ...(resume ? [['resume', true] as [string, boolean]] : [])])
    )
  const pausedIds = () => settings.forkIdleSweepPaused as string[]

  it("refuses an agent's resume with no window, and asks when one can", async () => {
    vi.stubEnv('CLAUDECODE', '1')
    await expect(inboxPause(true)).rejects.toThrow(
      /resuming a chat a person paused in the Decision inbox needs a person/
    )
    expect(pausedIds()).toEqual([PERSON_ROW])
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return asks.length > 1
    })
    await expect(inboxPause(true)).rejects.toThrow(/needs a person/)
    expect(pausedIds()).toEqual([PERSON_ROW])
    await inboxPause(true)
    expect(pausedIds()).toEqual([])
    expect(asks.map((ask) => ask.action)).toEqual(['inbox-resume', 'inbox-resume'])
    expect(asks.map((ask) => ask.detail)).toEqual([
      expect.stringContaining(PERSON_ROW),
      expect.stringContaining(PERSON_ROW)
    ])
  })

  it("pauses at once for an agent, and a person's own terminal resumes at once", async () => {
    settings.forkIdleSweepPaused = []
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    vi.stubEnv('CLAUDECODE', '1')
    await inboxPause(false)
    expect(pausedIds()).toEqual([PERSON_ROW])
    vi.stubEnv('CLAUDECODE', '')
    await inboxPause(true)
    expect(pausedIds()).toEqual([])
    expect(confirm).not.toHaveBeenCalled()
  })

  it('resumes at once from the window and a phone', async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    const dispatcher = new RpcDispatcher({ runtime, methods: FORK_IDLE_RECOVERY_RPC_METHODS })
    const resumeFrom = (options: Parameters<RpcDispatcher['dispatch']>[1]) =>
      dispatcher.dispatch(
        {
          id: '1',
          authToken: 'owner',
          method: 'fork.idleRecovery.pause',
          params: { chatId: PERSON_ROW, paused: false }
        },
        options
      )
    expect((await resumeFrom({ caller: { kind: 'desktop' } })).ok).toBe(true)
    expect(pausedIds()).toEqual([])
    settings.forkIdleSweepPaused = [PERSON_ROW]
    const phone = await resumeFrom({
      caller: { kind: 'paired-device', deviceId: 'phone-1' },
      clientKind: 'mobile'
    })
    expect(phone.ok).toBe(true)
    expect(pausedIds()).toEqual([])
    expect(confirm).not.toHaveBeenCalled()
  })
})

// BAD-1626: another feature's row in the Decision inbox (a source) is a cap on agents: an answer to
// a bot room chain held at its hop limit continues it, a Pause on a contract or babysitter row
// clears it. An agent's answer or Pause there waits for a person; a person's goes at once. Each
// source kind through the real sources table, CLI handler, socket and fork.idleRecovery methods.
describe("orca inbox answer and pause on another feature's row need a person (BAD-1626)", () => {
  const KINDS = [
    'hops',
    'contract',
    'babysit',
    'nudge',
    'goal',
    'pr-loop',
    'blocked-action'
  ] as const
  const calls: string[] = []
  let removals: (() => void)[] = []

  beforeEach(() => {
    guard.paused = new Set()
    calls.length = 0
    removals = KINDS.map((id) =>
      registerForkInboxSource({
        id,
        items: async () => [
          {
            chatId: `chat-${id}`,
            kind: 'chat',
            agent: 'claude',
            title: `Made-up ${id} row`,
            workspace: 'made-up-workspace',
            worktreeId: null,
            verdict: 'waiting_user',
            question: 'Go on?',
            reason: '',
            since: 1000,
            wakes: 0,
            wakeAt: null,
            paused: false,
            source: id
          }
        ],
        answer: async (chatId, text) => {
          calls.push(`answer ${chatId} ${text}`)
          return 'sent'
        },
        dismiss: async (chatId) => {
          calls.push(`dismiss ${chatId}`)
          return true
        }
      })
    )
    let settings: Record<string, unknown> = { forkIdleSweepMode: 'inbox' }
    startForkIdleRecovery(() => settings, {
      store: () => ({
        getSettings: () => settings,
        updateSettings: (updates) => {
          settings = { ...settings, ...updates }
        }
      })
    })
  })

  afterEach(() => {
    for (const remove of removals) {
      remove()
    }
  })

  const answerRow = (id: string) =>
    FORK_INBOX_HANDLERS['inbox answer'](
      cli([
        ['id', `chat-${id}`],
        ['text', 'keep going']
      ])
    )
  const pauseRow = (id: string) => FORK_INBOX_HANDLERS['inbox pause'](cli([['id', `chat-${id}`]]))

  it.each(KINDS)(
    "refuses an agent's answer and pause on a %s row with no window, and asks when one can",
    async (id) => {
      vi.stubEnv('CLAUDECODE', '1')
      await expect(answerRow(id)).rejects.toThrow(/a cap on agents raised.* needs a person/)
      await expect(pauseRow(id)).rejects.toThrow(/a cap on agents raised.* needs a person/)
      expect(calls).toEqual([])
      const asks: PairingPersonAsk[] = []
      setForkPairingPersonConfirm(async (ask) => {
        asks.push(ask)
        return asks.length > 2
      })
      await expect(answerRow(id)).rejects.toThrow(/needs a person/)
      await expect(pauseRow(id)).rejects.toThrow(/needs a person/)
      expect(calls).toEqual([])
      await answerRow(id)
      await pauseRow(id)
      expect(calls).toEqual([`answer chat-${id} keep going`, `dismiss chat-${id}`])
      expect(asks.map((ask) => ask.action)).toEqual(Array(4).fill('inbox-source'))
      expect(asks[0]!.detail).toContain(`chat-${id}`)
    }
  )

  it("answers and pauses at once from a person's own terminal, the window and a phone", async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    await answerRow('hops')
    await pauseRow('contract')
    const dispatcher = new RpcDispatcher({ runtime, methods: FORK_IDLE_RECOVERY_RPC_METHODS })
    const phone = await dispatcher.dispatch(
      {
        id: '1',
        authToken: 'owner',
        method: 'fork.idleRecovery.answer',
        params: { chatId: 'chat-hops', text: 'from the phone', source: 'hops' }
      },
      { caller: { kind: 'paired-device', deviceId: 'phone-1' }, clientKind: 'mobile' }
    )
    expect(phone.ok).toBe(true)
    const window = await dispatcher.dispatch(
      {
        id: '1',
        authToken: 'owner',
        method: 'fork.idleRecovery.pause',
        params: { chatId: 'chat-babysit', paused: true, source: 'babysit' }
      },
      { caller: { kind: 'desktop' } }
    )
    expect(window.ok).toBe(true)
    expect(calls).toEqual([
      'answer chat-hops keep going',
      'dismiss chat-contract',
      'answer chat-hops from the phone',
      'dismiss chat-babysit'
    ])
    expect(confirm).not.toHaveBeenCalled()
  })

  it("keeps an agent's answer to a chat's own question, which names no source", async () => {
    const confirm = vi.fn(async () => false)
    setForkPairingPersonConfirm(confirm)
    vi.stubEnv('CLAUDECODE', '1')
    const dispatcher = new RpcDispatcher({ runtime, methods: FORK_IDLE_RECOVERY_RPC_METHODS })
    const response = await dispatcher.dispatch(
      {
        id: '1',
        authToken: 'owner',
        method: 'fork.idleRecovery.answer',
        params: { chatId: ROW, text: 'use the second plan', callerAgentMarker: 'CLAUDECODE' }
      },
      { caller: { kind: 'local-cli' } }
    )
    expect(JSON.stringify(response)).not.toMatch(/needs a person/)
    expect(confirm).not.toHaveBeenCalled()
  })
})
