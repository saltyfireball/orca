// BAD-1312: `orca best-of` run from a chat with no pane (a bot's chat, a chat worker) starts its
// attempts the way `orca orchestration worker-start` does there: the CLI names no --from and the
// host names the chat's session as the caller. The real best-of handler and the real RuntimeClient
// (which reads the chat's session from the environment) talk over a real local socket to the real
// RPC dispatcher, its session-caller resolution and the real worker start.
// Stood in: the chat's session record and the agent placement (it needs a whole runtime).
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Only Date is fixed, so the wall clock cannot change a result; timers stay real.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.UTC(2026, 0, 15, 12))
})
afterEach(() => {
  vi.useRealTimers()
})

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../shared/app-lifecycle/app-environment', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  getAppEnvironment: () => ({
    getPath: () => paths.userData,
    getAppPath: () => paths.userData,
    isPackaged: () => false
  }),
  hasAppEnvironment: () => true
}))
const hostRef = vi.hoisted((): { current: object | null } => ({ current: null }))
vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => hostRef.current,
  onStructuredAgentSessionHostChanged: () => () => {}
}))
vi.mock(
  '../../runtime/rpc/methods/orchestration/worker/start/placement/worker-start-agent-placement',
  async (importActual) => ({
    ...(await importActual<Record<string, unknown>>()),
    placeWorkerAgent: async () => {
      throw new Error('placement stands in for a whole runtime')
    }
  })
)

import { getRuntimeMetadataPath } from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { ORCA_STRUCTURED_SESSION_ENV } from '../../../shared/agent-launch/environment/structured-session-marker'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { RuntimeClient } from '../../../cli/runtime/client'
import { FORK_BEST_OF_HANDLERS } from '../../../cli/fork/best-of-handlers'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { loadAllRpcMethods } from '../../runtime/rpc/methods/rpc-method-registry'
import {
  createSessionCallerHarness,
  SESSION_X,
  type SessionCallerHarness
} from '../../runtime/rpc/orchestration/callers/session.test-fixture'
import { forkBestOfStore } from './best-of-store'

const IDENTITY_ENV = [
  'ORCA_TERMINAL_HANDLE',
  'ORCA_PANE_KEY',
  ORCA_AGENT_SESSION_ID_ENV,
  ORCA_STRUCTURED_SESSION_ENV
]
const saved = new Map(IDENTITY_ENV.map((name) => [name, process.env[name]]))

let h: SessionCallerHarness
let profile: string
let server: Server
const methods: { method: string; agentSessionId?: string; from?: unknown }[] = []

/** This machine's Orca: each request line goes to the real dispatcher, as the runtime socket does. */
async function serve(): Promise<void> {
  const dispatcher = new RpcDispatcher({ runtime: h.runtime, methods: await loadAllRpcMethods() })
  const endpoint = join(profile, 'runtime.sock')
  server = createServer((socket) => {
    socket.setEncoding('utf8')
    let input = ''
    socket.on('data', (chunk: string) => {
      input += chunk
      if (!input.endsWith('\n')) {
        return
      }
      const request = JSON.parse(input)
      methods.push({
        method: request.method,
        agentSessionId: request.orchestrationCompatibilityEvidence?.agentSessionId,
        from: request.params?.from
      })
      void dispatcher.dispatch(request).then((reply) => socket.end(`${JSON.stringify(reply)}\n`))
    })
  })
  server.listen(endpoint)
  await once(server, 'listening')
  await writeFile(
    getRuntimeMetadataPath(profile),
    JSON.stringify({
      runtimeId: h.runtime.parts.host.getRuntimeId(),
      pid: process.pid,
      authToken: 'test',
      startedAt: Date.now(),
      transports: [{ kind: 'unix', endpoint }]
    }),
    { mode: 0o600 }
  )
}

beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'best-of-chat-'))
  paths.userData = profile
  methods.length = 0
  for (const name of IDENTITY_ENV) {
    delete process.env[name]
  }
  h = createSessionCallerHarness(hostRef)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start reads only these.
  vi.spyOn(h.runtime.parts.host, 'requireStore').mockReturnValue({
    getSettings: () => ({}),
    getBots: () => [],
    getRepos: () => [{ id: 'repo_1', path: '/work/repo', displayName: 'repo', kind: 'git' }]
  } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the repo the chat's workspace is in.
  vi.spyOn(h.runtime, 'showRepo').mockResolvedValue({
    id: 'repo_1',
    path: '/work/repo',
    kind: 'git'
  } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch context the start reads.
  vi.spyOn(h.runtime.parts.catalog, 'detectProjectLaunchContext').mockResolvedValue({
    agents: ['claude']
  } as never)
  vi.spyOn(h.runtime.parts.workers, 'validateOrchestrationAgentLauncher').mockReturnValue(undefined)
  await serve()
})

afterEach(async () => {
  for (const [name, value] of saved) {
    if (value === undefined) {
      delete process.env[name]
    } else {
      process.env[name] = value
    }
  }
  await new Promise<void>((resolve) => server.close(() => resolve()))
  h.close()
  vi.restoreAllMocks()
  await rm(profile, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('orca best-of from a chat with no pane', () => {
  it('starts each attempt with the chat as its caller, in one Run, as worker-start does', async () => {
    // A bot's or chat worker's environment: its session, the structured marker, no terminal.
    process.env[ORCA_AGENT_SESSION_ID_ENV] = SESSION_X
    process.env[ORCA_STRUCTURED_SESSION_ENV] = '1'
    const client = new RuntimeClient(profile, 60_000, null, null)
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    await FORK_BEST_OF_HANDLERS['best-of']!({
      flags: new Map<string, string | boolean>([
        ['count', '2'],
        ['prompt', 'Try the parser two ways.'],
        ['on', 'here'],
        ['repo', 'id:repo_1']
      ]),
      client,
      cwd: profile,
      json: true
    } as never)
    log.mockRestore()

    const starts = methods.filter((call) => call.method === 'orchestration.workerStart')
    expect(starts).toHaveLength(2)
    for (const start of starts) {
      expect(start.agentSessionId).toBe(SESSION_X)
      expect(start.from).toBeUndefined()
    }
    const [run] = await forkBestOfStore(profile).list()
    expect(run.attempts).toHaveLength(2)
    expect(run.attempts.map((attempt) => attempt.runId)).toEqual([
      run.attempts[0].runId,
      run.attempts[0].runId
    ])
    expect(run.attempts[0].runId).toEqual(expect.any(String))
    // The host took the chat as the caller: its Run is coordinated by the chat's session.
    const coordinator = h.db.db
      .prepare('SELECT coordinator_orca_session_id AS session FROM runs WHERE id = ?')
      .get(run.attempts[0].runId!) as { session: string | null } | undefined
    expect(coordinator?.session).toBe(SESSION_X)
    // Each attempt's worker is recorded on this host.
    for (const attempt of run.attempts) {
      expect(h.db.workerDispatches.getWorkerDispatch(attempt.dispatchId!)).toBeDefined()
    }
  })
})
