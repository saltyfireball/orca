// BAD-1877: a chat names an MCP server its agent reports failed, waiting for a sign-in, or still
// starting after a grace time, in one line, and the same row says when they are back. A Claude chat
// runs through the real host, launch, connection and acquisition with a stand-in CLI whose init lists
// its servers; its /mcp panel read goes through the RPC dispatcher and the real method. A Codex
// chat's startup notifications (the shape Codex's app-server sends) go through the adapter's hook
// into a real host's journal. `orca agent wait` and a worker's done report name the same servers.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HOST_TEST_SESSION,
  hostTestAttachParams
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type { AgentSessionMcpServerStatus } from '../../../shared/agent-session/options/protocol/agent-session-mcp'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { ensureTestStructuredAgentSessionHost } from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { stopStructuredAgentSessionRuntime } from '../../runtime/agent-session/installation/structured-agent-session-runtime'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { STRUCTURED_AGENT_SESSION_MCP_METHODS } from '../../runtime/rpc/methods/structured-sessions/catalog/structured-agent-session-mcp'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { forkDoneGate } from '../service-reply/send-methods-hooks'
import { forkMcpDownSentence, withForkMcpDownLine } from '../../../shared/fork/mcp-down'
import {
  forkAgentWaitWithMcpDown,
  forkCodexMcpStartupStatus,
  forkMcpPanelServers
} from './mcp-down-hooks'
import {
  CODEX_TEST_THREAD,
  openCodexTestChat,
  type CodexTestChat
} from './mcp-down-codex-chat.test-fixture'
import { forkMcpDownServers, forkMcpDownWritten, setForkMcpDownForTests } from './mcp-down-servers'

const FAKE_CLAUDE = join(import.meta.dirname, 'mcp-down-fake-claude.test-fixture.mjs')

let scratch: string
beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'fork-mcp-down-'))
  process.env.MCP_FAKE_SERVERS = join(scratch, 'servers.json')
})
afterAll(() => {
  delete process.env.MCP_FAKE_SERVERS
  rmSync(scratch, { recursive: true, force: true })
})
beforeEach(() => {
  setForkMcpDownForTests(null)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  setForkMcpDownForTests(null)
  setStructuredAgentSessionHost(null)
  await stopStructuredAgentSessionRuntime()
  vi.restoreAllMocks()
})

function servers(list: { name: string; status: string }[]): void {
  writeFileSync(process.env.MCP_FAKE_SERVERS!, JSON.stringify(list))
}

/** The chat's Orca rows about MCP servers, oldest first. */
async function mcpLines(host: Pick<StructuredAgentSessionHost, 'history'>, sessionId: string) {
  await forkMcpDownWritten(sessionId)
  const history = await host.history({ sessionId, direction: 'tail' })
  const bodies = history.ok ? history.page.items.map((item) => item.body) : []
  return bodies.filter(
    (body): body is Extract<typeof body, { kind: 'status' }> =>
      body.kind === 'status' && body.text.startsWith('MCP server')
  )
}

async function claudeChat() {
  const sessionId = `chat-${randomUUID()}`
  const host = await ensureTestStructuredAgentSessionHost({
    stateDirectory: join(scratch, 'state'),
    hostId: 'local',
    teammateHomeBots: () => [],
    claimKeyId: 'key-1',
    logger: { warn: () => {}, error: () => {} },
    resolveWorkspacePath: async () => scratch,
    resolveClaudeCommand: () => ({ command: process.execPath, prefixArgs: [FAKE_CLAUDE] }),
    resolveLaunchArgs: () => [],
    resolveClaudeAuthPolicy: () => ({ account: 'system' })
  })
  const params = hostTestAttachParams(null, {
    envelope: {
      sessionId,
      clientOperationId: `${Date.now()}-${'1'.padStart(32, '0')}`,
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    provider: 'claude',
    agent: 'claude',
    providerHandle: { kind: 'claude', sessionId: randomUUID(), leafUuid: null },
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: join(scratch, 'claude-home') }
  })
  expect(await host.attach({ callerKey: 'mcp-down' }, params)).toMatchObject({ ok: true })
  await vi.waitFor(
    () => expect(host.readStatusSummary(sessionId)?.hostExecutionPhase).toBe('ready'),
    { timeout: 15000 }
  )
  return { host, sessionId }
}

/** The /mcp panel's read of the chat, as the window asks it. */
function panelStatus(sessionId: string) {
  return new RpcDispatcher({
    runtime: new OrcaRuntimeService(),
    methods: STRUCTURED_AGENT_SESSION_MCP_METHODS
  }).dispatch(
    {
      id: '1',
      authToken: 'owner',
      method: 'agentSession.mcp',
      params: { sessionId, operation: { action: 'status' } }
    },
    { caller: { kind: 'desktop' } }
  )
}

describe('a Claude chat names an MCP server that failed (BAD-1877)', () => {
  it('shows one line naming the failed server and none for one that is up', async () => {
    servers([
      { name: 'docs-search', status: 'failed' },
      { name: 'tickets', status: 'connected' }
    ])
    const { host, sessionId } = await claudeChat()
    await vi.waitFor(async () => expect(await mcpLines(host, sessionId)).toHaveLength(1))
    const [line] = await mcpLines(host, sessionId)
    expect(line).toMatchObject({ kind: 'status', tone: 'warning' })
    expect(line!.text).toMatch(/^MCP server docs-search failed\. .*Open \/mcp in this chat/)
    expect(line!.text).not.toMatch(/tickets/)
    expect(forkMcpDownServers(sessionId)).toEqual([{ name: 'docs-search', state: 'failed' }])
  })

  it('clears the line when the panel finds the server back', async () => {
    servers([{ name: 'docs-search', status: 'needs-auth' }])
    const { host, sessionId } = await claudeChat()
    await vi.waitFor(async () => expect(await mcpLines(host, sessionId)).toHaveLength(1))
    expect((await mcpLines(host, sessionId))[0]!.text).toMatch(/docs-search needs a sign-in/)
    servers([{ name: 'docs-search', status: 'connected' }])
    const read = await panelStatus(sessionId)
    expect(read.ok, JSON.stringify(read)).toBe(true)
    const lines = await mcpLines(host, sessionId)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ kind: 'status', text: 'MCP server docs-search is back.' })
    expect(lines[0]).not.toHaveProperty('tone')
    expect(forkMcpDownServers(sessionId)).toEqual([])
  })

  it('writes no line when every server is up', async () => {
    servers([
      { name: 'docs-search', status: 'connected' },
      { name: 'tickets', status: 'disabled' }
    ])
    const { host, sessionId } = await claudeChat()
    await panelStatus(sessionId)
    expect(await mcpLines(host, sessionId)).toEqual([])
  })
})

describe('a Codex chat names an MCP server that failed (BAD-1877)', () => {
  let rig: QueuedMessageTestRig
  const THREAD = 'thread-own'
  const startup = (name: string, status: string, threadId = THREAD) =>
    forkCodexMcpStartupStatus(THREAD, {
      type: 'notification',
      sessionId: HOST_TEST_SESSION,
      threadId,
      method: 'mcpServer/startupStatus/updated',
      params: { threadId, name, status, error: null, failureReason: null }
    })

  beforeEach(async () => {
    rig = await createQueuedMessageTestRig()
    setStructuredAgentSessionHost(rig.host)
  })
  afterEach(async () => {
    await rig.dispose()
  })

  it('names a failed server, a slow one after the grace time, and clears when both are ready', async () => {
    let clock = 1_000
    setForkMcpDownForTests({ now: () => clock })
    startup('docs-search', 'starting')
    startup('tickets', 'starting')
    startup('tickets', 'ready')
    expect(await mcpLines(rig.host, HOST_TEST_SESSION)).toEqual([])
    startup('docs-search', 'failed', 'thread-other')
    expect(await mcpLines(rig.host, HOST_TEST_SESSION)).toEqual([])
    startup('builds', 'starting')
    startup('docs-search', 'failed')
    let lines = await mcpLines(rig.host, HOST_TEST_SESSION)
    expect(lines.map((line) => line.text)).toEqual([
      expect.stringMatching(/^MCP server docs-search failed\./)
    ])
    clock += 16_000
    startup('docs-search', 'failed')
    lines = await mcpLines(rig.host, HOST_TEST_SESSION)
    expect(lines).toHaveLength(1)
    expect(lines[0]!.text).toMatch(/^MCP server docs-search failed, and builds is still starting\./)
    startup('docs-search', 'ready')
    startup('builds', 'ready')
    lines = await mcpLines(rig.host, HOST_TEST_SESSION)
    expect(lines).toEqual([
      expect.objectContaining({ text: 'MCP servers docs-search and builds are back.' })
    ])
  })

  it('names the servers in orca agent wait and in a worker report', async () => {
    startup('docs-search', 'failed')
    const waited = await forkAgentWaitWithMcpDown(
      Promise.resolve({
        requestId: 'request-1',
        orcaSessionId: HOST_TEST_SESSION,
        status: 'done' as const
      })
    )
    expect(waited.forkMcpDown).toEqual([{ name: 'docs-search', state: 'failed' }])
    expect(withForkMcpDownLine(waited, 'done: the turn ended (success).')).toBe(
      'done: the turn ended (success).\nThat chat: MCP server docs-search failed. The agent works without its tools until it is back.'
    )
    const dir = mkdtempSync(join(tmpdir(), 'fork-mcp-down-db-'))
    const db = new OrchestrationDb(join(dir, 'orchestration.db'))
    try {
      const context = {
        runtime: new OrcaRuntimeService(),
        orchestrationCaller: { sessionId: HOST_TEST_SESSION } as never
      }
      const done = { type: 'worker_done', subject: 'Done', body: 'Built it.' }
      const gated = await forkDoneGate(context, db, done, undefined)
      expect(gated).toEqual({
        params: {
          ...done,
          body: "Built it.\n\n[Orca] In this worker's chat: MCP server docs-search failed. The agent works without its tools until it is back."
        }
      })
      const status = { type: 'status_update', subject: 'Working', body: 'Half way.' }
      expect(await forkDoneGate(context, db, status, undefined)).toEqual({ params: status })
      startup('docs-search', 'ready')
      expect(await forkDoneGate(context, db, done, undefined)).toEqual({ params: done })
      expect(
        (await forkAgentWaitWithMcpDown(Promise.resolve({ orcaSessionId: HOST_TEST_SESSION })))
          .forkMcpDown
      ).toBeUndefined()
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('a Codex server started twice is back only once it is up (BAD-1877)', () => {
  let chat: CodexTestChat
  const WARN =
    'The agent works without its tools until it is back. Open /mcp in this chat to sign in or reconnect.'
  // Codex starts a thread's MCP servers twice: each report goes through the adapter's emit.
  const startup = (name: string, status: string) =>
    chat.notify('mcpServer/startupStatus/updated', {
      threadId: CODEX_TEST_THREAD,
      name,
      status,
      error: status === 'failed' ? 'exited with code 1' : null,
      failureReason: null
    })
  /** The chat's lines once there are `expected`: under load a row can land after its notification. */
  const settledLines = (expected: number) =>
    vi.waitFor(async () => {
      const lines = await mcpLines(chat.host, chat.sessionId)
      expect(lines).toHaveLength(expected)
      return lines
    })
  const panel = (servers: { name: string; status: AgentSessionMcpServerStatus }[]) =>
    forkMcpPanelServers(chat.sessionId, true, {
      status: 'ok',
      servers: servers.map((server) => ({
        ...server,
        source: null,
        toolCount: null,
        error: null,
        canSignIn: false,
        canReconnect: false,
        canToggle: false
      }))
    })

  beforeEach(async () => {
    chat = await openCodexTestChat()
    setStructuredAgentSessionHost(chat.host)
  })
  afterEach(async () => {
    await chat.dispose()
  })

  it('failed, starting, failed: one warning row that never says back', async () => {
    startup('probe-dead', 'starting')
    startup('probe-dead', 'failed')
    expect(await settledLines(1)).toEqual([
      expect.objectContaining({ tone: 'warning', text: `MCP server probe-dead failed. ${WARN}` })
    ])
    startup('probe-dead', 'starting')
    expect(await settledLines(1)).toEqual([
      expect.objectContaining({ tone: 'warning', text: `MCP server probe-dead failed. ${WARN}` })
    ])
    expect(forkMcpDownServers(chat.sessionId)).toEqual([{ name: 'probe-dead', state: 'failed' }])
    startup('probe-dead', 'failed')
    expect(await settledLines(1)).toEqual([
      expect.objectContaining({ tone: 'warning', text: `MCP server probe-dead failed. ${WARN}` })
    ])
  })

  it('failed, starting, ready: the same row says it is back', async () => {
    startup('probe-slow', 'starting')
    startup('probe-slow', 'failed')
    await settledLines(1)
    startup('probe-slow', 'starting')
    expect(await settledLines(1)).toEqual([
      expect.objectContaining({ tone: 'warning', text: `MCP server probe-slow failed. ${WARN}` })
    ])
    startup('probe-slow', 'ready')
    await vi.waitFor(async () =>
      expect((await mcpLines(chat.host, chat.sessionId))[0]).not.toHaveProperty('tone')
    )
    const lines = await mcpLines(chat.host, chat.sessionId)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ kind: 'status', text: 'MCP server probe-slow is back.' })
    expect(forkMcpDownServers(chat.sessionId)).toEqual([])
  })

  it('keeps each server by the same rule and says back once every named one is up', async () => {
    startup('alpha', 'failed')
    startup('beta', 'failed')
    await vi.waitFor(async () =>
      expect((await mcpLines(chat.host, chat.sessionId))[0]?.text).toMatch(
        /^MCP servers alpha and beta failed\./
      )
    )
    startup('alpha', 'starting')
    startup('beta', 'ready')
    await vi.waitFor(async () =>
      expect((await mcpLines(chat.host, chat.sessionId))[0]?.text).toMatch(
        /^MCP server alpha failed\. /
      )
    )
    // beta, back already, starts again: the row stays as it is until beta is up too.
    startup('beta', 'starting')
    startup('alpha', 'ready')
    expect(await settledLines(1)).toEqual([
      expect.objectContaining({ tone: 'warning', text: `MCP server alpha failed. ${WARN}` })
    ])
    startup('beta', 'ready')
    await vi.waitFor(async () =>
      expect(await mcpLines(chat.host, chat.sessionId)).toEqual([
        expect.objectContaining({ text: 'MCP servers alpha and beta are back.' })
      ])
    )
  })

  it('does not call back a server that is turned off or no longer listed', async () => {
    startup('gamma', 'failed')
    startup('delta', 'failed')
    await settledLines(1)
    panel([
      { name: 'gamma', status: 'disabled' },
      { name: 'delta', status: 'failed' }
    ])
    await vi.waitFor(async () =>
      expect((await mcpLines(chat.host, chat.sessionId))[0]?.text).toMatch(
        /^MCP server delta failed\. /
      )
    )
    panel([])
    await vi.waitFor(async () =>
      expect(await mcpLines(chat.host, chat.sessionId)).toEqual([
        expect.objectContaining({
          text: 'MCP servers gamma and delta are turned off or no longer listed in this chat.'
        })
      ])
    )
    expect((await mcpLines(chat.host, chat.sessionId))[0]!.text).not.toMatch(/back/)
  })
})

describe('the sentence for several servers (BAD-1877)', () => {
  it('names the servers of each state together, with words that agree', () => {
    expect(
      forkMcpDownSentence([
        { name: 'local-models', state: 'starting' },
        { name: 'notes-index', state: 'failed' },
        { name: 'wiki', state: 'needs-auth' },
        { name: 'files', state: 'failed' }
      ])
    ).toBe(
      'MCP servers notes-index and files failed, wiki needs a sign-in, and local-models is still starting.'
    )
    expect(
      forkMcpDownSentence([
        { name: 'local-models', state: 'starting' },
        { name: 'notes-index', state: 'failed' },
        { name: 'files', state: 'starting' }
      ])
    ).toBe('MCP server notes-index failed, and local-models and files are still starting.')
    expect(forkMcpDownSentence([{ name: 'wiki', state: 'needs-auth' }])).toBe(
      'MCP server wiki needs a sign-in.'
    )
  })
})
