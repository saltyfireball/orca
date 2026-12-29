// BAD-1222: a service with no terminal or chat mails a worker (by Dispatch or session, here or on a
// paired server) and the worker's answer lands in the --reply-to bot's chat. Runs the real CLI
// against a real RPC server and two paired runtimes whose stores, send, reply and relay are real.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { readAnswerSenderSnapshot } from '../../../shared/agent-session/journal/answer-sender-snapshot'
import { botChat } from '../../runtime/rpc/methods/orchestration/federation/sending-bot-turn.test-fixture'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { forkAgentWorkerLine } from './agent-worker-rows'
import { forkAgentWorkerRowLines } from '../../../shared/fork/agent-worker-line'
import type * as RemoteOwnedCalls from '../../runtime/orchestration/federation/remote-owned/remote-owned-calls'
import { createRootDispatch } from '../../runtime/orchestration/db/root-dispatch-test-fixture'
import { openRemoteRunLink } from '../../runtime/orchestration/db/remote-owned/remote-run-links'
import {
  adoptRemoteAttempt,
  reserveRemotePlacement
} from '../../runtime/orchestration/db/remote-owned/remote-placements'
import type { OrchestrationEnvironmentTransport } from '../../runtime/orchestration/federation/environment-transport'
import type { OrchestrationSessionCaller } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { RpcContext } from '../../runtime/rpc/core'
import { ORCHESTRATION_METHODS } from '../../runtime/rpc/methods/orchestration/orchestration'
import { ORCHESTRATION_REPLY_METHOD } from '../../runtime/rpc/methods/orchestration/messaging/reply-method'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { TERMINAL_QUERY_METHODS } from '../../runtime/rpc/methods/terminal/terminal-query-methods'

vi.mock(
  '../../runtime/orchestration/federation/relay/federation-relay-scheduler',
  async (original) => ({
    ...(await original<object>()),
    federationRelayRetryDelayMs: () => 0
  })
)

// The server's record of its worker is read from the server's real store; only that one lookup call
// is answered here instead of over a peer Run, which this rig does not open.
const workerShown = vi.hoisted(() => ({ read: (_dispatchId: string): unknown => null }))
vi.mock(
  '../../runtime/orchestration/federation/remote-owned/remote-owned-calls',
  async (original) => {
    const actual = await original<typeof RemoteOwnedCalls>()
    return {
      ...actual,
      callRemoteOwnedServer: (...args: Parameters<typeof actual.callRemoteOwnedServer>) => {
        const [, , call] = args
        const { dispatch } = (call.params ?? {}) as { dispatch?: string }
        return call.method === 'orchestration.workerShow'
          ? Promise.resolve(workerShown.read(dispatch ?? ''))
          : actual.callRemoteOwnedServer(...args)
      }
    }
  }
)

const COORD_PANE = 'tab_c:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const WORKER_PANE = 'tab_w:dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const SCOUT_CHAT = '11111111-1111-4111-8111-111111111111'
const WORKER_ON_B = '22222222-2222-4222-8222-222222222222'
const scoutChat = `orca_session_id:${SCOUT_CHAT}`
const workerOnB = `orca_session_id:${WORKER_ON_B}`

type Side = { db: OrchestrationDb; runtime: OrcaRuntimeService; dispatcher: RpcDispatcher }

// Every identity an Orca terminal or chat would give a process, cleared: the caller is a service.
const AGENT_ENV = [
  'ORCA_AGENT_SESSION_ID',
  'ORCA_AGENT_SESSION_SPAWN_TOKEN',
  'ORCA_AGENT_SESSION_TOOL_TOKEN',
  'ORCA_TERMINAL_HANDLE',
  'ORCA_PANE_KEY',
  'ORCA_AGENT_PANE',
  'ORCA_AGENT_LAUNCH',
  'ORCA_AGENT_LAUNCH_TOKEN',
  'ORCA_STRUCTURED_SESSION',
  'ORCA_BOT_TOOLS_TOKEN',
  'ORCA_MCP_TOKEN',
  'ORCA_PAIRING_CODE',
  'ORCA_REMOTE_PAIRING',
  'ORCA_ENVIRONMENT',
  'ORCA_RUNTIME_SOURCE_ID',
  'ORCA_RUNTIME_SOURCE_INCARNATION',
  'ORCA_RUNTIME_SOURCE_PROFILE_PATH',
  'CODEX_THREAD_ID'
]

describe('a service mails a worker and gets its answer in a bot chat', () => {
  let dir: string
  let a: Side
  let b: Side
  const servers = new Map<Side, OrcaRuntimeRpcServer>()

  async function cli(side: Side, ...args: string[]) {
    for (const name of AGENT_ENV) {
      vi.stubEnv(name, '')
    }
    const userDataPath = join(dir, side === a ? 'cli-a' : 'cli-b')
    vi.stubEnv('ORCA_USER_DATA_PATH', userDataPath)
    if (!servers.has(side)) {
      mkdirSync(userDataPath, { recursive: true })
      const server = new OrcaRuntimeRpcServer({
        runtime: side.runtime,
        userDataPath,
        methods: [...STATUS_METHODS, ...TERMINAL_QUERY_METHODS, ...ORCHESTRATION_METHODS]
      })
      await server.start()
      servers.set(side, server)
    }
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    process.exitCode = 0
    try {
      const cliPath = '../../../cli/index'
      const { main } = await import(cliPath)
      await main(['orchestration', ...args, '--json', '--full'])
      const last: unknown = logs.mock.lastCall?.[0] ?? errors.mock.lastCall?.[0]
      return typeof last === 'string' ? JSON.parse(last) : undefined
    } finally {
      logs.mockRestore()
      errors.mockRestore()
      process.exitCode = 0
    }
  }

  function openSide(name: string, machine: string, transport?: OrchestrationEnvironmentTransport) {
    const db = new OrchestrationDb(join(dir, `${name}.db`))
    const runtime = new OrcaRuntimeService(null, undefined, {
      orchestrationEnvironmentTransport: transport
    })
    vi.spyOn(runtime.parts.host, 'readMachineName').mockReturnValue(machine)
    vi.spyOn(runtime.parts.records, 'getTerminalHandleForPaneKey').mockReturnValue(null)
    const panes: Record<string, string> = { term_coord: COORD_PANE, term_w: WORKER_PANE }
    vi.spyOn(runtime.parts.records, 'getLiveTerminalPaneKey').mockImplementation(
      (h) => panes[h] ?? null
    )
    vi.spyOn(runtime.parts.records, 'getTerminalPaneKey').mockImplementation(
      (h) => panes[h] ?? null
    )
    vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
      undefined
    )
    vi.spyOn(runtime.parts.mail, 'notifyMessageArrived').mockImplementation(() => {})
    runtime.parts.crew.setOrchestrationDb(db)
    return {
      db,
      runtime,
      dispatcher: new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS })
    }
  }

  const transport: OrchestrationEnvironmentTransport = {
    resolve: () => ({
      environmentId: 'env_b',
      name: 'devB',
      peerFingerprint: 'fingerprint_b',
      homePeerFingerprint: 'fingerprint_a'
    }),
    hasEnvironment: () => true,
    call: async (_selector, method, params) => {
      if (method === 'status.get') {
        return {
          id: 'status',
          ok: true,
          result: b.runtime.parts.host.getStatus(),
          _meta: { runtimeId: b.runtime.parts.host.getRuntimeId() }
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher answers with the envelope the transport returns.
      return (await b.dispatcher.dispatch(
        {
          id: `from_a_${method}`,
          authToken: 'a-device-token',
          method,
          params,
          orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
        },
        {
          authenticatedCallerFingerprint: 'fingerprint_a',
          pairedDeviceId: 'device_a',
          clientKind: 'runtime'
        }
      )) as RuntimeRpcResponse<unknown>
    }
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-service-worker-mail-'))
    b = openSide('b', 'Build Box')
    a = openSide('a', 'Office Mac', transport)
    // Scout is a bot on A; the worker on B is a plain chat, no bot's.
    const scout = botChat('Scout', SCOUT_CHAT)
    const saved = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: WORKER_ON_B }))
    const worker = agentSessionConversationView(saved)
    const records: Record<string, unknown> = { [SCOUT_CHAT]: scout.record, [WORKER_ON_B]: worker }
    const host = {
      deps: {
        store: {
          getConversation: (id: string) => records[id] ?? null,
          listConversations: () => Object.values(records)
        }
      },
      tabs: { getSessionTabId: () => null }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the routing reads only the session store.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    vi.spyOn(a.runtime.parts.bots.records, 'list').mockReturnValue([scout.bot])
    vi.spyOn(a.runtime.parts.bots.records, 'enabled').mockReturnValue(true)
    vi.spyOn(b.runtime.parts.bots.records, 'list').mockReturnValue([])
  })

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    for (const server of servers.values()) {
      await server.stop()
    }
    servers.clear()
    a.runtime.parts.orchestration.stopOrchestrationFederationRelay()
    b.runtime.parts.orchestration.stopOrchestrationFederationRelay()
    a.db.close()
    b.db.close()
    rmSync(dir, { recursive: true, force: true })
    vi.unstubAllEnvs()
  })

  function workerHere(side: Side = a): string {
    const run = side.db.runs.createRun({
      objective: 'Nightly',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: COORD_PANE
    })
    const task = side.db.tasks.createTask({ spec: 'Check the build', runId: run.id })
    const dispatch = createRootDispatch(side.db, task.id, 'term_w', WORKER_PANE)
    return dispatch.id
  }

  const ask = (side: Side, ...args: string[]) =>
    cli(
      side,
      'send',
      '--as-service',
      '--service-name',
      'Night Watch',
      '--type',
      'question',
      '--subject',
      'Build status?',
      '--body',
      'Is main green?',
      ...args
    )

  it("lands in a worker's Dispatch mailbox from the service, and its answer in the reply-to chat", async () => {
    const dispatchId = workerHere()
    const sent = await ask(
      a,
      '--to',
      `dispatch:${dispatchId}`,
      '--reply-to',
      'bot:Scout',
      '--reply-chat',
      `chat:${SCOUT_CHAT}`
    )
    expect(sent).toMatchObject({ ok: true })
    const [mail] = a.db.inbox.getUnreadMessages(`dispatch:${dispatchId}`)
    expect(mail).toMatchObject({ from_handle: 'unknown', subject: 'Build status?' })
    expect(readAnswerSenderSnapshot(mail!.answer_sender_snapshot)).toMatchObject({
      name: 'Night Watch'
    })

    const replied = await cli(a, 'reply', '--id', mail!.id, '--body', 'Green.', '--from', 'term_w')
    expect(replied).toMatchObject({ ok: true })
    expect(a.db.inbox.getUnreadMessages(scoutChat)).toMatchObject([
      { body: 'Green.', reply_to: mail!.id, subject: 'Re: Build status?' }
    ])
    expect(a.db.inbox.getAllMessagesForHandle('unknown')).toHaveLength(0)
  })

  it('carries mail to a worker on a paired server under the reply-to chat, and brings its answer there', async () => {
    const sent = await ask(a, '--to', workerOnB, '--on', 'devB', '--reply-to', 'bot:Scout')
    expect(sent).toMatchObject({ ok: true, result: { server: 'devB' } })
    const [onB] = b.db.inbox.getUnreadMessages(workerOnB)
    expect(onB).toMatchObject({ from_handle: 'Night Watch on Office Mac', type: 'question' })
    expect(readAnswerSenderSnapshot(onB!.answer_sender_snapshot)).toMatchObject({
      name: 'Night Watch'
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reply reads only these caller fields.
    const worker = {
      address: workerOnB,
      terminalHandle: null,
      orcaSessionId: WORKER_ON_B,
      sessionId: WORKER_ON_B,
      paneKey: null
    } as unknown as OrchestrationSessionCaller
    await ORCHESTRATION_REPLY_METHOD.handler({ id: onB!.id, body: 'Green.' }, {
      runtime: b.runtime,
      orchestrationCaller: worker
    } as RpcContext)
    a.runtime.parts.orchestration.ensureOrchestrationFederationRelay()
    await vi.waitFor(() => expect(a.db.inbox.getUnreadMessages(scoutChat)).toHaveLength(1))
    expect(a.db.inbox.getUnreadMessages(scoutChat)[0]).toMatchObject({
      body: 'Green.',
      from_handle: `${workerOnB} on Build Box`
    })
  })

  it("sends a service's mail to a worker the paired server runs for this Run to that worker, and its answer to the reply-to chat", async () => {
    const dispatchId = workerHere(b)
    workerShown.read = (id) => ({
      dispatch: { assigneeHandle: b.db.dispatches.getDispatchContextById(id)?.assignee_handle }
    })
    const runId = a.db.runs.createRun({
      objective: 'Nightly',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: COORD_PANE
    }).id
    const link = openRemoteRunLink(a.db, runId, {
      environmentId: 'env_b',
      name: 'devB',
      peerFingerprint: 'fingerprint_b',
      homePeerFingerprint: 'fingerprint_a',
      pairingRevision: 1
    })
    const { task } = reserveRemotePlacement(a.db, {
      link,
      taskId: 'task_0123456789ab',
      requestKey: 'key',
      create: { spec: 'Check the build' },
      creator: { kind: 'system' }
    })
    adoptRemoteAttempt(a.db, link, { taskId: task.id, dispatchId })

    const sent = await ask(a, '--to', `dispatch:${dispatchId}`, '--reply-to', 'bot:Scout')
    expect(sent).toMatchObject({ ok: true, result: { server: 'devB' } })
    const [onB] = b.db.inbox.getUnreadMessages(`dispatch:${dispatchId}`)
    expect(onB).toMatchObject({ from_handle: 'Night Watch on Office Mac', type: 'question' })

    const replied = await cli(b, 'reply', '--id', onB!.id, '--body', 'Green.', '--from', 'term_w')
    expect(replied).toMatchObject({ ok: true })
    a.runtime.parts.orchestration.ensureOrchestrationFederationRelay()
    await vi.waitFor(() => expect(a.db.inbox.getUnreadMessages(scoutChat)).toHaveLength(1))
    expect(a.db.inbox.getUnreadMessages(scoutChat)[0]).toMatchObject({ body: 'Green.' })
  })

  it('refuses before sending: another server without --reply-to, a terminal, and --from', async () => {
    await expect(ask(a, '--to', workerOnB, '--on', 'devB')).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid_argument' }
    })
    await expect(ask(a, '--to', 'term_w')).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid_argument' }
    })
    await expect(ask(a, '--to', `dispatch:ctx_x`, '--from', 'term_coord')).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid_argument' }
    })
    expect(b.db.inbox.getUnreadMessages(workerOnB)).toHaveLength(0)
    expect(a.db.inbox.getUnreadMessages('term_w')).toHaveLength(0)
  })

  it('names a worker session given as a bot chat, and how to mail it', async () => {
    const dispatchId = workerHere()
    a.db.db
      .prepare('UPDATE dispatch_contexts SET assignee_orca_session_id = ? WHERE id = ?')
      .run(WORKER_ON_B, dispatchId)
    const refused = await ask(a, '--to', 'bot:Scout', '--chat', WORKER_ON_B)
    expect(refused).toMatchObject({ ok: false })
    expect(refused.error.message).toContain(
      `${WORKER_ON_B} is a worker's session on Office Mac, not a chat of Scout. Mail that worker with --to orca_session_id:${WORKER_ON_B} or --to dispatch:${dispatchId}.`
    )
  })

  it("agent show names a worker session's Dispatch and the paired computer that coordinates it", () => {
    const dispatchId = workerHere()
    const { run_id } = a.db.dispatches.getDispatchContextById(dispatchId)!
    a.db.db
      .prepare('UPDATE dispatch_contexts SET assignee_orca_session_id = ? WHERE id = ?')
      .run(WORKER_ON_B, dispatchId)
    a.db.db
      .prepare(
        'INSERT INTO peer_runs (run_id, conversation_id, peer_fingerprint, home_run_id, home_label) VALUES (?, ?, ?, ?, ?)'
      )
      .run(run_id, 'peerconv_0123456789ab', 'fingerprint_home', 'run_home', 'Front Desk')
    const forkWorker = forkAgentWorkerLine(a.db, WORKER_ON_B)!
    expect(forkAgentWorkerRowLines({ forkWorker })).toEqual([
      `  worker: dispatch:${dispatchId} · coordinated from Front Desk`
    ])
    expect(forkAgentWorkerLine(a.db, SCOUT_CHAT)).toBeNull()
  })
})
