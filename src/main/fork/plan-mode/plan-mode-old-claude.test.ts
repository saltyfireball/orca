// BAD-2214: Claude Code before 2.1.269 lets a process started with --dangerously-skip-permissions
// write files in Plan without a permission request (seen with 2.1.258 to 2.1.268; 2.1.269 asks).
// The real Claude adapter, launch options and message options, over a stand-in connection that
// keeps what each process was started with and which modes it was asked for.
import { afterEach, expect, it, vi } from 'vitest'
import type { ClaudeStreamJsonConnection } from '../../claude/claude-stream-json-connection'
import { claudeVersionReaches } from '../../claude/cli-capabilities/claude-hook-event-versions'
import { ClaudeStructuredSessionAdapter } from '../../claude/structured/claude-structured-session-adapter'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../../claude/structured/launch/claude-structured-launch-resolution'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { forkClaudeOutdatedInit } from './plan-mode-old-claude'

const SESSION = '00000000-0000-4000-8000-00000000c1a4'
const FLAG = 'dangerously-skip-permissions'

afterEach(() => setStructuredAgentSessionHost(null))

/** A Full access chat on a claude of `version`, acquired with its saved mode. */
async function openChat(version: string, saved: 'default' | 'plan') {
  const started: { flag: boolean; permissionMode: unknown }[] = []
  const setPermissionMode = vi.fn(async (_mode: string) => {})
  const adapter = new ClaudeStructuredSessionAdapter({
    resolveLaunch: async () => ({
      pathToClaudeCodeExecutable: '/usr/local/bin/claude',
      options: {
        ...CLAUDE_STRUCTURED_BASE_OPTIONS,
        sessionId: SESSION,
        extraArgs: { [FLAG]: null }
      },
      cwd: '/tmp/claude-old-plan',
      claudeConfigDir: '/tmp/claude-old-plan-config',
      providerSessionId: SESSION,
      resumeLeafUuid: null,
      resumesTranscript: false,
      cliFlag: async (flag) =>
        claudeVersionReaches(version, flag.firstVersion) ? 'supported' : 'unsupported',
      continuesChain: false
    }),
    openConnection: async (launch) => {
      started.push({
        flag: Object.hasOwn(launch.options.extraArgs ?? {}, FLAG),
        permissionMode: launch.options.permissionMode
      })
      const connection: ClaudeStreamJsonConnection = {
        pid: 4245,
        spawned: Promise.resolve(),
        closed: false,
        exitVerdict: { root: 'live', tree: 'live' },
        send: async (_message, beforeDispatch) => {
          await beforeDispatch?.()
        },
        close: async () => true,
        interrupt: async () => undefined,
        cancelAsyncMessage: async () => false,
        setModel: async () => {},
        setPermissionMode,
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
          account: {}
        }),
        getSettings: async () => ({}),
        getContextUsage: async () => ({
          categories: [],
          totalTokens: 0,
          maxTokens: 200_000,
          rawMaxTokens: 200_000,
          percentage: 0,
          model: 'claude-sonnet-4-6',
          isAutoCompactEnabled: true,
          memoryFiles: [],
          mcpTools: [],
          agents: []
        }),
        renameSession: async () => {}
      }
      return connection
    }
  })
  await adapter.acquire({
    identity: {
      sessionId: 'chat-1',
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'claude',
      providerHandle: null
    },
    fence: 1,
    spawnToken: 'spawn-1',
    options: { interactionMode: saved },
    events: { appendItem: () => {}, appendTombstone: () => {}, publish: () => {} }
  })
  const restartsFor = (interactionMode: 'default' | 'plan') =>
    adapter.requiresModelTransitionRestart({
      sessionId: 'chat-1',
      fence: 1,
      executionOptions: { interactionMode }
    })
  const sendInPlan = () =>
    adapter.dispatch({
      sessionId: 'chat-1',
      clientMessageId: 'client-1',
      fence: 1,
      executionOptions: { interactionMode: 'plan' },
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'plan it' }] }
    })
  return { started, setPermissionMode, restartsFor, sendInPlan }
}

it.each(['2.1.258', '2.1.268'])(
  'starts Plan without the Full access flag on claude %s, and Full access with it',
  async (version) => {
    const plan = await openChat(version, 'plan')
    expect(plan.started).toEqual([{ flag: false, permissionMode: 'default' }])
    expect(plan.restartsFor('plan')).toBe(false)
    // Claude refuses a later switch to bypass there, so leaving Plan needs the flagged start.
    expect(plan.restartsFor('default')).toBe(true)

    const build = await openChat(version, 'default')
    expect(build.started).toMatchObject([{ flag: true }])
    expect(build.restartsFor('default')).toBe(false)
    expect(build.restartsFor('plan')).toBe(true)
  }
)

it('never puts a flagged old process in Plan when its restart was put off', async () => {
  const { sendInPlan, setPermissionMode } = await openChat('2.1.268', 'default')
  const outcome = await sendInPlan().catch((error: unknown) => error)
  expect(outcome).not.toMatchObject({ state: 'accepted' })
  expect(setPermissionMode).not.toHaveBeenCalledWith('plan', expect.anything())
})

it.each(['2.1.269', '2.1.356'])('switches in place on claude %s', async (version) => {
  const plan = await openChat(version, 'plan')
  expect(plan.started).toMatchObject([{ flag: true }])
  expect(plan.restartsFor('default')).toBe(false)
  const build = await openChat(version, 'default')
  expect(build.restartsFor('plan')).toBe(false)
})

it('says once that an old claude is outdated, and nothing for a newer one', async () => {
  const appendItem = vi.fn(async (_identity: unknown, _body: unknown) => {})
  setStructuredAgentSessionHost(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the note reads only these host members.
    {
      conversation: async () => ({ journal: { appendItem } }),
      deps: { store: { getRecord: () => null, getConversation: () => null } }
    } as unknown as StructuredAgentSessionHost
  )
  forkClaudeOutdatedInit('chat-new', { claude_code_version: '2.1.269' })
  forkClaudeOutdatedInit('chat-none', {})
  forkClaudeOutdatedInit('chat-old', { claude_code_version: '2.1.258' })
  forkClaudeOutdatedInit('chat-old', { claude_code_version: '2.1.258' })
  await vi.waitFor(() => expect(appendItem).toHaveBeenCalled())
  expect(appendItem).toHaveBeenCalledTimes(1)
  expect(appendItem.mock.calls[0]?.[1]).toMatchObject({
    presentation: 'claude-outdated',
    tone: 'warning'
  })
})
