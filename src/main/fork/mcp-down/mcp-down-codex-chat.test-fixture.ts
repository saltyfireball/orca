// BAD-1877: a Codex chat through the real adapter and host, with a stand-in app-server connection.
// `notify` hands a frame to the connection's notification handler, as Codex's app-server sends it,
// so it reaches the adapter's emit and its fork hook the way a live chat's frame does.
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers
} from '../../codex/app-server/codex-app-server-connection-types'
import { CodexStructuredSessionAdapter } from '../../codex/structured/session-lifecycle/codex-structured-session-adapter'
import { CODEX_STRUCTURED_AGENT } from '../../codex/structured/launch/codex-structured-agent-definition'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { attachFingerprintFields } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { createStructuredAgentSessionOwnerProbe } from '../../runtime/agent-session/ownership/structured-agent-session-owner-probe'
import { computeAgentSessionPayloadFingerprint } from '../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { createStructuredAgentSessionOperationId } from '../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'

export const CODEX_TEST_THREAD = 'thread-mcp-down-1'

export type CodexTestChat = {
  host: StructuredAgentSessionHost
  sessionId: string
  /** One app-server notification to the chat. */
  notify: (method: string, params: Record<string, unknown>) => void
  dispose: () => Promise<void>
}

/** `answer` replies to a request before the stand-in's own answers; undefined leaves it to them. */
export async function openCodexTestChat(
  answer: (method: string, params: Record<string, unknown>) => unknown = () => undefined,
  hostDeps: Partial<ConstructorParameters<typeof StructuredAgentSessionHost>[0]> = {}
): Promise<CodexTestChat> {
  const sessionId = `codex-chat-${randomUUID()}`
  const root = await mkdtemp(join(tmpdir(), 'fork-mcp-down-codex-'))
  const workDir = join(root, 'work')
  const codexHome = join(root, 'codex-home')
  await mkdir(workDir, { recursive: true })
  await mkdir(codexHome, { recursive: true })
  let clock = 1_700_000_000_000
  let handlers: CodexAppServerConnectionHandlers = {}
  const store = await openTestAgentSessionRecordStore(root)
  const journalDatabase = await openTestAgentSessionDatabase(root)

  const connect = async (next: CodexAppServerConnectionHandlers) => {
    handlers = next
    let closed = false
    const connection: CodexAppServerConnection = {
      pid: 42_001,
      get closed() {
        return closed
      },
      request: async (method, params, options) => {
        const own = await answer(method, params ?? {})
        if (own !== undefined) {
          options?.onReply?.(own)
          return own
        }
        switch (method) {
          case 'initialize':
            return { userAgent: 'stub-codex' }
          case 'thread/start':
          case 'thread/resume':
            return {
              thread: { id: CODEX_TEST_THREAD, turns: [] },
              model: 'gpt-5-codex',
              approvalPolicy: 'on-request'
            }
          case 'thread/turns/list':
            return { data: [], nextCursor: null }
          case 'skills/list':
          case 'model/list':
            return { data: [] }
          default:
            return {}
        }
      },
      notify: () => {},
      respond: () => true,
      respondWithError: () => {},
      close: async () => {
        closed = true
        return true
      }
    }
    await next.onSpawned?.(42_001)
    return connection
  }

  const adapter = new CodexStructuredSessionAdapter({
    providerInvocation: {
      resolveLaunchArgs: () => [],
      resolveWorkspacePath: async () => workDir,
      resolveEnvironment: async () => ({ CODEX_HOME: codexHome })
    },
    resolveLaunch: async () => ({
      command: 'codex',
      prefixArgs: [],
      args: ['app-server'],
      cwd: workDir,
      codexHome,
      resumeThreadId: null,
      env: { CODEX_HOME: codexHome }
    }),
    openConnection: (_launch, next) => connect(next ?? {}),
    readProcessStartTime: async () => 1_700_000_000_000,
    sharedServers: () => false
  })
  const host = new StructuredAgentSessionHost({
    agents: new StructuredAgentRegistry([{ definition: CODEX_STRUCTURED_AGENT, adapter }]),
    logger: createStructuredAgentSessionLogger(),
    store,
    adapter,
    journalDatabase,
    now: () => clock,
    claimKeyId: 'test-key-mcp-down',
    checkpointFolder: (_location, folder) => folder,
    probeOwner: createStructuredAgentSessionOwnerProbe('local', async () => ({
      outcome: 'pid-absent'
    })),
    ...hostDeps
  })

  const params = {
    envelope: {
      sessionId,
      clientOperationId: createStructuredAgentSessionOperationId(() => randomUUID(), ++clock),
      expectedRuntimeFence: null,
      payloadFingerprint: '0'.repeat(64)
    },
    location: {
      executionHostId: 'local' as const,
      wslDistro: null,
      workspaceId: `folder:${workDir}`,
      workspaceKind: 'folder' as const
    },
    provider: 'codex' as const,
    agent: 'codex' as const,
    accountHome: { variable: 'CODEX_HOME' as const, path: codexHome },
    runtimeKind: 'native' as const
  }
  params.envelope.payloadFingerprint = computeAgentSessionPayloadFingerprint({
    method: 'agentSession.attach',
    sessionId,
    fields: attachFingerprintFields(params)
  })
  const attached = await host.attach({ callerKey: 'desktop:mcp-down' }, params)
  if (!attached.ok) {
    throw new Error(`attach failed: ${JSON.stringify(attached)}`)
  }

  return {
    host,
    sessionId,
    notify: (method, frame) => handlers.onNotification?.(method, frame),
    dispose: async () => {
      await host.close(sessionId, 'user-close').catch(() => {})
      await host.flushAllStreamedEvents().catch(() => {})
      await closeTestAgentSessionDatabase(root)
      await rm(root, { recursive: true, force: true })
    }
  }
}
