// BAD-2193: `service_tier = "priority"` in the owner's Codex config also priced every worker,
// automation, review and generated text. Codex answers `thread/start` with the config's tier unless
// the request names one, so what matters here is the request, or the command line, that leaves Orca.
import { describe, expect, it, vi } from 'vitest'
import { toAgentSessionOptionValues } from '#shared/agent-launch/choices/agent-launch-preferences'
import { DEFAULT_CODEX_REVIEW_COMMAND, reviewCommandLine } from '#shared/fork/reviewer-gate'
import { getCommitMessageAgentSpec } from '#shared/source-control/ai/generation/commit-message-agent-spec'
import { withLaunchModel } from '../../codex/structured/launch/codex-structured-launch-resolution'
import { openCodexThread } from '../../codex/structured/threads/codex-structured-thread-open'
import { structuredWorkerLaunchReceipt } from '../../runtime/rpc/methods/orchestration/worker/start/launch/worker-launch-preferences'
import { resolveAgentTerminalCreateOptions } from '../../runtime/terminal/launch/runtime-agent-terminal-startup'
import { buildWorktreeStartupForAgent } from '../../runtime/workspaces/startup/runtime-worktree-agent-startup'
import { forkAgentProfileChatCreate } from '../agent-profiles/agent-profile-launch-apply'
import { forkLaunched } from '../launch-defaults/runtime-automation-service-hooks'
import { runInForkMcpLaunchScope } from '../mcp-profiles/mcp-launch-scope'
import { forkBotChatTier } from './background-codex-tier'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp', isPackaged: false } }))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

type Run = <T>(launch: () => Promise<T>) => Promise<T>
type Options = Record<string, string>

const worker: Run = (launch) => runInForkMcpLaunchScope({ kind: 'worker' }, launch)
const person: Run = (launch) => runInForkMcpLaunchScope({ kind: 'interactive' }, launch)
const automation: Run = async (launch) => {
  const runtime = { store: { getSettings: () => ({}) } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch wrapper reads only the automation's own fields and the settings.
  const wrapped = forkLaunched(launch as never) as (
    runtime: never,
    request: never
  ) => Promise<never>
  const saved = { id: 'a', name: 'Nightly', agentId: 'codex', workspaceMode: 'existing' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
  return wrapped(runtime as never, { automation: saved } as never)
}

/** Creates a chat inside `run` and opens its thread, as Codex sees it. */
async function opened(run: Run, options: Options | undefined, resume?: string, refuses = false) {
  const created = await run(() =>
    forkAgentProfileChatCreate(
      {
        envelope: { sessionId: 's1' },
        provider: 'codex',
        agent: 'codex',
        location: {},
        ...(options ? { options } : {})
      },
      async (params) => params
    )
  )
  const requests: Record<string, unknown>[] = []
  const connection = {
    markOutdated: vi.fn(),
    request: async (method: string, params?: unknown) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the client is only ever sent an object of params.
      requests.push({ method, ...(params as Record<string, unknown>) })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the client is only ever sent an object of params.
      if (refuses && 'serviceTier' in (params as object)) {
        throw new Error('codex app-server thread/start failed: unknown variant for serviceTier')
      }
      return { thread: { id: 'thread-1', turns: [] }, model: 'gpt', serviceTier: 'default' }
    }
  }
  await openCodexThread(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an open only sends requests.
    connection as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an open reads only the folder and the thread to resume.
    withLaunchModel({ cwd: '/work', resumeThreadId: resume ?? null } as never, created.options),
    undefined
  )
  return { requests, options: created.options }
}

describe('a Codex chat', () => {
  it('opens at the default tier for a worker and an automation, and the receipt says so', async () => {
    for (const run of [worker, automation]) {
      const { requests, options } = await opened(run, { model: 'gpt-6' })
      expect(requests).toMatchObject([{ method: 'thread/start', serviceTier: 'default' }])
      const requested = { agent: 'codex' as const, model: null, effort: null }
      expect(
        structuredWorkerLaunchReceipt({ requested, effective: null }, options).effective
      ).toEqual({ agent: 'codex', model: 'gpt-6', effort: null, serviceTier: 'default' })
    }
    expect((await opened(worker, undefined, 'thread-1')).requests).toMatchObject([
      { method: 'thread/resume', serviceTier: 'default' }
    ])
  })

  it('follows the config when a person opens it, and keeps a picked tier', async () => {
    expect((await opened(person, { model: 'gpt-6' })).requests[0]).not.toHaveProperty('serviceTier')
    expect((await opened((launch) => launch(), undefined)).requests[0]).not.toHaveProperty(
      'serviceTier'
    )
    for (const run of [worker, automation]) {
      expect((await opened(run, { serviceTier: 'priority' })).options).toEqual({
        serviceTier: 'priority'
      })
      expect((await opened(run, { fastMode: 'true' })).options).toEqual({ fastMode: 'true' })
    }
  })

  it('still opens on a Codex that refuses the value', async () => {
    const { requests } = await opened(worker, undefined, undefined, true)
    expect(requests).toHaveLength(2)
    expect(requests[1]).not.toHaveProperty('serviceTier')
  })

  it("a bot's background run is on the default tier, its open chat and its pick are not touched", () => {
    expect(forkBotChatTier('codex', {}, true)).toEqual({ serviceTier: 'default' })
    expect(forkBotChatTier('codex', {}, false)).toEqual({})
    expect(forkBotChatTier('codex', { serviceTier: 'priority' }, true)).toEqual({
      serviceTier: 'priority'
    })
    expect(forkBotChatTier('claude', {}, true)).toEqual({})
  })
})

describe('a Codex terminal', () => {
  const runtime = {
    platform: 'linux' as const,
    pty: { shellOverride: undefined, terminalWindowsWslDistro: null }
  }

  /** The command of a terminal in a workspace, and of one that starts with its new workspace. */
  async function commands(
    run: Run,
    settings: Record<string, unknown> = {},
    options?: Options,
    agent: 'codex' | 'claude' = 'codex'
  ): Promise<string[]> {
    const existing = await run(() =>
      resolveAgentTerminalCreateOptions(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the plan reads only the scope's id, path and connection.
        { id: 'w', path: '/tmp', connectionId: null, repo: null, folderWorkspace: null } as never,
        { startupAgent: agent, launchRuntime: runtime },
        {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the plan reads only settings from the store.
          store: { getSettings: () => settings } as never,
          hostIdentity: 'host-1',
          toSessionOptions: (preferences) => toAgentSessionOptionValues({ ...preferences })
        },
        options
      )
    )
    const created = await run(() =>
      buildWorktreeStartupForAgent({
        repo: { path: '/tmp', connectionId: null },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the plan reads only the launch settings given here.
        settings: settings as never,
        agent,
        sessionOptions: options,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the plan reads the platform and the PTY shell.
        getLaunchRuntime: () =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startup reads only these three fields of the runtime.
          ({ platform: 'linux', shell: 'posix', launchRuntime: runtime }) as never,
        toSessionOptions: () => undefined
      })
    )
    return [existing.command ?? '', created.startup.command]
  }

  it('starts at the default tier for a worker and an automation, whatever model it names', async () => {
    for (const run of [worker, automation]) {
      for (const command of [
        ...(await commands(run)),
        ...(await commands(run, { agentDefaultArgs: { codex: '--model gpt-old' } })),
        ...(await commands(run, {}, { model: 'gpt-6' }))
      ]) {
        expect(command).toMatch(/'?-c'? '?service_tier=default'?/)
      }
    }
  })

  it('keeps a tier the owner picked in Orca, and names none for a person or another agent', async () => {
    for (const [settings, options] of [
      [{ agentDefaultArgs: { codex: '-c service_tier=priority' } }, undefined],
      [{ agentLaunchChoices: { codex: { options: { serviceTier: 'priority' } } } }, undefined],
      [{}, { serviceTier: 'priority' }]
    ] as const) {
      for (const command of await commands(worker, settings, options)) {
        expect(command).toContain('service_tier=priority')
        expect(command).not.toContain('service_tier=default')
      }
    }
    for (const command of [
      ...(await commands(person)),
      ...(await commands(worker, {}, undefined, 'claude'))
    ]) {
      expect(command).not.toContain('service_tier')
    }
  })
})

it('a review and a generated commit message run on the default tier', () => {
  const line = reviewCommandLine({
    template: DEFAULT_CODEX_REVIEW_COMMAND,
    prompt: 'p',
    model: 'gpt-6',
    platform: 'linux'
  })
  expect(line).toContain("-c service_tier=default 'p'")
  const args = getCommitMessageAgentSpec('codex')?.buildArgs({ prompt: '', model: 'gpt-6' }) ?? []
  expect(args[args.indexOf('service_tier=default') - 1]).toBe('-c')
})
