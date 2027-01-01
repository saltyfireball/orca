// A real host and Claude adapter over a scripted CLI whose turns stay open until the test ends them.
import { setImmediate } from 'node:timers/promises'
import type {
  ClaudeStreamJsonConnection,
  ClaudeStreamJsonConnectionHandlers
} from '../../claude/claude-stream-json-connection'
import { ClaudeStructuredSessionAdapter } from '../../claude/structured/claude-structured-session-adapter'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../../claude/structured/launch/claude-structured-launch-resolution'
import { HOST_TEST_THREAD as THREAD } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { structuredClaudeLifecycleEvent } from '../../runtime/agent-session/installation/structured-claude-runtime-adapter'

type QueuedRigOptions = NonNullable<Parameters<typeof createQueuedMessageTestRig>[0]>

export async function createClaudeOpenTurnChat(
  permissionMode: 'acceptEdits' | 'plan',
  rigOptions: Pick<QueuedRigOptions, 'now'> & {
    hostDeps?: QueuedRigOptions['hostDeps']
    /** As each agent starts, such as to place it under the background service. */
    onAgentStart?: () => void
  } = {}
) {
  /** Each message Claude read, with the mode it ran in and whether it joined a turn. */
  const read: { text: string; mode: string; joined: boolean }[] = []
  let mode: string = permissionMode
  let open: string | null = null
  let handlers: ClaudeStreamJsonConnectionHandlers = {}
  let closed = false
  let rig: QueuedMessageTestRig | undefined
  const emit = (frame: Record<string, unknown>) =>
    handlers.onMessage?.({ session_id: THREAD, parent_tool_use_id: null, ...frame })
  const finish = (aborted = false, result?: Record<string, unknown>) => {
    const uuid = open
    if (uuid === null) {
      return
    }
    open = null
    emit({
      type: 'result',
      ...(aborted
        ? {
            subtype: 'error_during_execution',
            is_error: true,
            terminal_reason: 'aborted_streaming'
          }
        : { subtype: 'success', is_error: false, ...result }),
      uuid: `${uuid}-result`
    })
    emit({ type: 'command_lifecycle', command_uuid: uuid, state: 'completed', uuid: `${uuid}-end` })
    emit({ type: 'system', subtype: 'session_state_changed', state: 'idle', uuid: `${uuid}-idle` })
  }
  const run = (message: Record<string, unknown>) => {
    const uuid = String(message.uuid)
    const text = /"text":"([^"]*)"/.exec(JSON.stringify(message.message))?.[1] ?? ''
    read.push({ text, mode, joined: open !== null })
    emit({ type: 'command_lifecycle', command_uuid: uuid, state: 'started', uuid: `${uuid}-start` })
    if (open === null) {
      open = uuid
      emit({ type: 'system', subtype: 'init', permissionMode: mode, uuid: `${uuid}-init` })
    }
    emit({ ...message, isReplay: true })
  }
  const connection: ClaudeStreamJsonConnection = {
    pid: 4242,
    spawned: Promise.resolve(),
    get closed() {
      return closed
    },
    exitVerdict: { root: 'live', tree: 'live' },
    send: async (message, beforeDispatch) => {
      await beforeDispatch?.()
      void setImmediate().then(() => run(message))
    },
    close: async () => {
      if (!closed) {
        closed = true
        Object.assign(connection.exitVerdict, { root: 'exited', tree: 'exited' })
        handlers.onExit?.(new Error('closed'), { expected: true })
      }
      return true
    },
    interrupt: async () => {
      void setImmediate().then(() => finish(true))
      return undefined
    },
    cancelAsyncMessage: async () => false,
    setModel: async () => {},
    setPermissionMode: async (next) => {
      mode = next
      emit({
        type: 'system',
        subtype: 'status',
        status: null,
        permissionMode: next,
        uuid: `m-${next}`
      })
    },
    applyFlagSettings: async () => {},
    stopTask: async () => {},
    backgroundTask: async () => false,
    supportedModels: async () => [],
    mcpServerStatus: async () => [],
    initializationResult: async () => ({
      commands: [],
      output_style: 'default',
      available_output_styles: ['default'],
      models: [],
      account: { tokenSource: 'x' }
    }),
    getSettings: async () => ({}),
    getContextUsage: async () => {
      throw new Error('not scripted')
    },
    renameSession: async () => {}
  }
  const adapter = new ClaudeStructuredSessionAdapter({
    resolveLaunch: async () => ({
      pathToClaudeCodeExecutable: '/usr/local/bin/claude',
      options: { ...CLAUDE_STRUCTURED_BASE_OPTIONS, sessionId: THREAD, permissionMode },
      cwd: '/private-fixture/workspace',
      claudeConfigDir: '/private-fixture/claude',
      providerSessionId: THREAD,
      resumeLeafUuid: null,
      resumesTranscript: false,
      cliFlag: async () => 'supported',
      continuesChain: false
    }),
    onEvent: (event) => {
      const lifecycle = structuredClaudeLifecycleEvent(event)
      if (lifecycle) {
        void rig?.host.handleAdapterEvent(lifecycle)
      }
    },
    onDispatchSettledLate: (settlement) => {
      void rig?.host.mutations.settleLateDispatch(settlement).catch(() => {})
    },
    openConnection: async (_launch, given) => {
      rigOptions.onAgentStart?.()
      handlers = given ?? {}
      closed = false
      Object.assign(connection.exitVerdict, { root: 'live', tree: 'live' })
      return connection
    }
  })
  rig = await createQueuedMessageTestRig({
    ...rigOptions,
    agent: 'claude',
    hostDeps: { ...rigOptions.hostDeps, adapter },
    attach: { options: { interactionMode: permissionMode === 'plan' ? 'plan' : 'default' } }
  })
  return { rig, read, finish, emit, connection }
}
