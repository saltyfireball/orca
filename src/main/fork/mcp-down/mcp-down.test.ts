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
import { hostTestAttachParams } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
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
import { withForkMcpDownLine } from '../../../shared/fork/mcp-down'
import { forkAgentWaitWithMcpDown, forkCodexMcpStartupStatus } from './mcp-down-hooks'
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
    expect(lines[0]!.text).toMatch(/^MCP servers docs-search failed, builds is still starting\./)
    startup('docs-search', 'ready')
    startup('builds', 'ready')
    lines = await mcpLines(rig.host, HOST_TEST_SESSION)
    expect(lines).toEqual([
      expect.objectContaining({ text: 'MCP servers docs-search, builds are back.' })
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
