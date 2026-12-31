// BAD-2195: what a chat starts never runs wider than that chat. With Full access as the owner's
// default, a chat on Ask starts a worker, runs `agent launch`, creates a terminal, saves an automation
// and makes a worktree with an agent; the terminal's
// real command line and the saved launch setup must ask. Real CLI evidence, RPC dispatcher and
// methods, chat host, store and terminal plan; only the PTY spawn is stood in for.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { OrchestrationRequestEvidence } from '../../../cli/orchestration/identity/orchestration-compatibility-envelope'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-values'
import { toAgentSessionOptionValues } from '#shared/agent-launch/choices/agent-launch-preferences'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import type { Automation } from '#shared/automations/automation-definition'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import '../../runtime/orchestration/db/contract-constants'
import '../../runtime/orchestration/db/messages/mailbox-routing-page'
import '../../runtime/orchestration/db/dispatch-row-writer'
import '../../runtime/orchestration/db/attempt-outcome-projection'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { AGENT_LAUNCH_METHODS } from '../../runtime/rpc/methods/agent-launch/agent-launch'
import { AUTOMATION_METHODS } from '../../runtime/rpc/methods/automations/automations'
import { TERMINAL_LIFECYCLE_METHODS } from '../../runtime/rpc/methods/terminal/terminal-lifecycle-methods'
import { resolveManagedWorktreeCreateStartup } from '../../runtime/workspaces/startup/managed-worktree-create-startup'
import { startWorker } from '../../runtime/rpc/methods/orchestration/worker/worker-start-method'
import { reopenWorkerTerminal } from '../../runtime/rpc/methods/orchestration/worker/follow-up/worker-follow-up-placement'
import { createWorkerReleaseFixture } from '../../runtime/rpc/methods/orchestration/worker/release/worker-release.test-fixture'
import { resolveAgentTerminalCreateOptions } from '../../runtime/terminal/launch/runtime-agent-terminal-startup'
import type { TerminalCreateOptions } from '../../runtime/terminal/launch/terminal-create-options'
import { runWithinStarterPermission } from './starter-permission-scope'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

const CHAT = testOrcaSessionId('4a1f6c2e-8b3d-4e7a-9c15-0d2b6e8f1a37')
const WORKTREE = 'repo::worktree'
const YOLO = '--dangerously-bypass-approvals-and-sandbox'
const FULL = /--dangerously-(bypass-approvals-and-sandbox|skip-permissions)|bypassPermissions/
const ASKS = /'?-a'? '?on-request'? '?-s'? '?read-only'?/

let rig: QueuedMessageTestRig | undefined
let dispose: (() => void) | undefined

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'fork-starter-permission-'))
  installFakeAppEnvironment({ getPath: () => testState.dir })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  dispose?.()
  dispose = undefined
  await rig?.dispose()
  rig = undefined
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  vi.restoreAllMocks()
})

/** A host whose owner starts every agent on Full access in terminals, and a chat on `mode`. */
async function host(mode: AgentChatPermissionChoice, settings: Record<string, unknown> = {}) {
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    sessionId: CHAT,
    attach: { options: { permissionMode: mode } }
  })
  setStructuredAgentSessionHost(rig.host)
  const store = await createStore()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the caller passes only settings the store knows.
  store.updateSettings({
    agentPermissionDefault: 'full-access',
    nativeChatDefault: false,
    nativeChatProviders: {},
    ...settings
  } as never)
  store.addRepo({ id: 'r1', path: '/repo', displayName: 'Studio', badgeColor: '#fff', addedAt: 1 })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real Store is what the runtime is built on.
  const { runtime, db } = createWorkerReleaseFixture(store as never)
  dispose = () => db.close()
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  const scope = {
    id: WORKTREE,
    path: '/tmp',
    connectionId: null,
    // `terminal create` reads a bare agent name only in a project's workspace.
    repo: { id: 'r1', path: '/repo' },
    folderWorkspace: null
  }
  vi.spyOn(runtime.parts.catalog, 'showTerminalWorkspaceLaunchScope').mockResolvedValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a launch reads only the scope's id, path and connection.
    scope as never
  )
  const commands: string[] = []
  vi.spyOn(runtime.parts.launches, 'createTerminal').mockImplementation(
    async (_selector, opts: TerminalCreateOptions = {}) => {
      const planned = await resolveAgentTerminalCreateOptions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the terminal plan reads only the scope's id, path and connection.
        scope as never,
        {
          ...opts,
          launchRuntime: {
            platform: 'darwin',
            pty: { shellOverride: undefined, terminalWindowsWslDistro: null }
          }
        },
        {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the terminal plan reads only settings from the store.
          store: store as never,
          hostIdentity: 'host-1',
          toSessionOptions: (preferences) => toAgentSessionOptionValues({ ...preferences })
        },
        opts.sessionOptions
      )
      commands.push(planned.command ?? '')
      return { handle: 'term_worker', worktreeId: WORKTREE, title: 'worker' }
    }
  )
  // The checkout is stood in for; the new workspace's agent command is planned for real.
  vi.spyOn(runtime.parts.workspaceCreation, 'createManagedWorktree').mockImplementation(
    async (args) => {
      const repo = store.getRepo('r1')!
      const plans = runtime.parts.startupPrompts.startupPlans
      const planned = await resolveManagedWorktreeCreateStartup(args, store.getSettings(), {
        agent: (...inputs) => plans.forAgent(repo, ...inputs),
        draft: (...inputs) => plans.forDraft(repo, ...inputs)
      })
      commands.push(planned.effectiveStartup?.command ?? '')
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a launch reads only the workspace id and its first terminal.
      return {
        worktree: { id: WORKTREE },
        startupTerminal: { handle: 'term_worker', paneKey: 'tab:pane' }
      } as never
    }
  )
  const call = (
    methods: readonly unknown[],
    method: string,
    params: Record<string, unknown>,
    env: Record<string, string> = { ORCA_AGENT_SESSION_ID: CHAT }
  ) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both method lists are the dispatcher's own.
    new RpcDispatcher({ runtime, methods: methods as never }).dispatch(
      {
        id: '1',
        authToken: 'owner',
        method,
        params,
        ...new OrchestrationRequestEvidence(env).envelopeFor(method, {
          remote: false,
          mutation: true,
          requestId: undefined
        })
      },
      { caller: { kind: 'local-cli' } }
    )
  const launch = async (
    extra: Record<string, unknown> = {},
    env?: Record<string, string>
  ): Promise<string> => {
    const reply = await call(
      AGENT_LAUNCH_METHODS,
      'agent.launch',
      { agent: 'codex', target: { kind: 'existing', worktree: `id:${WORKTREE}` }, ...extra },
      env
    )
    expect(reply.ok, JSON.stringify(reply)).toBe(true)
    return commands.at(-1) ?? ''
  }
  const worker = async (from: 'chat' | 'terminal'): Promise<string> => {
    await startWorker(
      {
        from: from === 'chat' ? formatOrcaSessionAddress(CHAT) : 'term_coord',
        spec: 'Do work',
        agent: 'codex',
        worktree: `id:${WORKTREE}`
      },
      {
        runtime,
        orchestrationCaller:
          from === 'terminal'
            ? undefined
            : {
                address: formatOrcaSessionAddress(CHAT),
                terminalHandle: null,
                paneKey: null,
                orcaSessionId: CHAT,
                sessionId: CHAT,
                workspaceId: WORKTREE
              }
      }
    )
    return commands.at(-1) ?? ''
  }
  /** `orca terminal create --command <command>`, as the CLI sends it. */
  const terminal = async (command: string, env?: Record<string, string>): Promise<string> => {
    const reply = await call(
      TERMINAL_LIFECYCLE_METHODS,
      'terminal.create',
      { worktree: `id:${WORKTREE}`, command },
      env
    )
    expect(reply.ok, JSON.stringify(reply)).toBe(true)
    return commands.at(-1) ?? ''
  }
  /** `orca worktree create --agent <agent>`, as the CLI sends it to a host that takes agent.launch. */
  const worktree = (agent: string, env?: Record<string, string>): Promise<string> =>
    launch(
      { agent, target: { kind: 'create-worktree', create: { repo: 'id:r1', name: 'x' } } },
      env
    )
  const saved = (): Automation => store.listAutomations()[0]!
  const automate = async (extra: Record<string, unknown> = {}): Promise<Automation> => {
    const reply = await call(AUTOMATION_METHODS, 'automation.create', {
      name: 'Nightly',
      prompt: 'Run the checks.',
      agentId: 'codex',
      repo: 'id:r1',
      workspaceMode: 'new_per_run',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      dtstart: Date.UTC(2026, 0, 1),
      ...extra
    })
    expect(reply.ok, JSON.stringify(reply)).toBe(true)
    return saved()
  }
  const edit = async (updates: Record<string, unknown>): Promise<Automation> => {
    const reply = await call(AUTOMATION_METHODS, 'automation.update', { id: saved().id, updates })
    expect(reply.ok, JSON.stringify(reply)).toBe(true)
    return saved()
  }
  return { launch, worker, terminal, worktree, automate, edit }
}

describe('a chat on Ask, with Full access as the owner default (BAD-2195)', () => {
  it('starts a terminal worker on Ask', async () => {
    const command = await (await host('ask')).worker('chat')
    expect(command).toMatch(ASKS)
    expect(command).not.toContain(YOLO)
  })

  it('launches an agent on Ask, over a wider mode or flag the launch names', async () => {
    const h = await host('ask')
    for (const extra of [
      {},
      { sessionOptions: { permissionMode: 'full-access' } },
      { agentArgs: YOLO }
    ]) {
      const command = await h.launch(extra)
      expect(command, JSON.stringify(extra)).toMatch(ASKS)
      expect(command, JSON.stringify(extra)).not.toContain(YOLO)
    }
  })

  it.each(['codex', 'claude'])(
    'creates a terminal with the bare command %s on Ask (BAD-2266)',
    async (agent) => {
      const h = await host('ask')
      const [held, person] = [await h.terminal(agent), await h.terminal(agent, {})]
      expect(person).toMatch(FULL)
      expect(held).toContain(agent)
      expect(held).not.toMatch(FULL)
    }
  )

  it.each(['codex', 'claude'])(
    'makes a worktree with the agent %s on Ask (BAD-2271)',
    async (agent) => {
      const h = await host('ask')
      const [held, person] = [await h.worktree(agent), await h.worktree(agent, {})]
      expect(person).toMatch(FULL)
      expect(held).toContain(agent)
      expect(held).not.toMatch(FULL)
    }
  )

  it('creates a terminal on Ask when the owner Arguments carry the full access flag', async () => {
    const h = await host('ask', {
      agentPermissionDefault: 'own',
      agentDefaultArgs: { codex: `${YOLO} --search` }
    })
    const command = await h.terminal('codex')
    expect(command).toMatch(ASKS)
    expect(command).not.toContain(YOLO)
    expect(command).toContain('--search')
  })

  it('leaves a command that names its own mode as it was typed', async () => {
    const h = await host('ask')
    expect(await h.terminal('codex -a untrusted')).toBe('codex -a untrusted')
  })

  it("asks when the owner's own Arguments carry the full access flag", async () => {
    const h = await host('ask', {
      agentPermissionDefault: 'own',
      agentDefaultArgs: { codex: `${YOLO} --model gpt-old --search` }
    })
    for (const command of [await h.worker('chat'), await h.launch()]) {
      expect(command).toMatch(ASKS)
      expect(command).not.toContain(YOLO)
      expect(command).toMatch(/gpt-old.*--search/)
    }
    const picked = await h.launch({ sessionOptions: { model: 'gpt-new' } })
    expect(picked).toContain('gpt-new')
    expect(picked).not.toContain('gpt-old')
    expect((await h.automate()).launchPreferences?.permissionMode).toBe('ask')
  })

  it('saves and edits an automation on Ask, over a wider mode or flag it names', async () => {
    const h = await host('ask')
    expect((await h.automate()).launchPreferences?.permissionMode).toBe('ask')
    for (const updates of [
      { launchSetupPatch: { choices: { permissionMode: 'full-access' } } },
      { extraAgentArgs: '--model gpt-6' },
      { prompt: 'Run them twice.', launchSetupPatch: { arguments: { kind: 'value', value: YOLO } } }
    ]) {
      const edited = await h.edit(updates)
      expect(edited.launchPreferences?.permissionMode, JSON.stringify(updates)).toBe('ask')
      expect(JSON.stringify(edited)).not.toContain(YOLO)
    }
  })

  it('resumes a finished terminal worker on Ask', async () => {
    const resume = vi.fn().mockResolvedValue({ ok: true, handle: 'term_worker' })
    await runWithinStarterPermission(
      'ask',
      () => ({ agentPermissionDefault: 'full-access' }),
      () =>
        reopenWorkerTerminal(
          { resumeAgentSessionInWorkspace: resume },
          WORKTREE,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resume request reads only the agent and its session here.
          { agent: 'codex', providerSession: { id: 'thread-1' } } as never,
          'ctx_1'
        )
    )
    expect(resume.mock.lastCall?.[1]).toMatchObject({ launchPreferences: { mode: 'ask' } })
  })
})

it('a chat on Auto starts its agents on Auto', async () => {
  const h = await host('auto')
  for (const command of [await h.worker('chat'), await h.launch(), await h.terminal('codex')]) {
    expect(command).toContain('--approve-for-me')
    expect(command).not.toContain(YOLO)
  }
  expect((await h.automate()).launchPreferences?.permissionMode).toBe('auto')
})

it.each(['full-access', 'own'] as const)('a chat on %s starts work as before', async (mode) => {
  const h = await host(mode)
  expect(await h.worker('chat')).toContain(YOLO)
  expect(await h.launch()).toContain(YOLO)
  expect(await h.terminal('codex')).toContain(YOLO)
  expect(await h.worktree('codex')).toContain(YOLO)
  expect((await h.automate()).launchPreferences).toBeUndefined()
})

it("a coordinator or launch in a terminal takes the owner's default", async () => {
  const h = await host('ask')
  expect(await h.worker('terminal')).toContain(YOLO)
  expect(await h.launch({}, {})).toContain(YOLO)
})
