// BAD-2217: Pause all pressed, or a spend cap reached, while an automation's new workspace is being
// made. The real dispatch, launch functions, runtime, git and switch; the hold comes from the store's
// write of the new worktree, and stand-ins where an agent would start record each one.
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { requestAutomationDispatch } from '../../automations/dispatch/automation-dispatch-request'
import { launchAutomationChatAgent } from '../../automations/launch/automation-chat-agent-launch'
import { launchAutomationTerminalAgent } from '../../automations/launch/automation-terminal-launch'
import type { AutomationLauncher } from '../../automations/launch/automation-launch'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from '../pause-all/pause-all-state'
import { git, programsProject } from '../repo-programs-off/repo-programs-off.test-support'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('#shared/app-lifecycle/app-environment', async (importOriginal) => {
  const real = await importOriginal<{ getAppEnvironment: () => object }>()
  return {
    ...real,
    getAppEnvironment: () =>
      Object.create(real.getAppEnvironment(), { getPath: { value: () => paths.userData } }),
    hasAppEnvironment: () => paths.userData !== ''
  }
})
const cap = vi.hoisted(() => ({ reached: false }))
vi.mock('../agent-guards/agent-guards-scopes', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  forkAutomationCapRefusal: (_id: string, trigger: string) =>
    cap.reached && trigger !== 'manual' ? 'Past its daily spend cap' : null
}))
vi.mock('../../automations/ownership/orcad-fenced-automation', () => ({
  isOrcadFencedAutomation: () => false,
  ORCAD_FENCED_AUTOMATION: 'fenced'
}))
// Where a chat's agent would start; it records the chat and opens none.
const agents = vi.hoisted((): string[] => [])
vi.mock(
  '../../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    createStructuredAgentSessionForWorktree: async ({ agent }: { agent: string }) => {
      agents.push(agent)
      throw new Error('stopped at the chat')
    }
  })
)

const roots: string[] = []
let pressed: Promise<unknown> = Promise.resolve()
beforeEach(() => {
  cap.reached = false
  agents.length = 0
  resetForkPauseAllCacheForTests()
})
afterEach(async () => {
  await pressed
  resetForkPauseAllCacheForTests()
  // The folder's name stays set: an empty one is this checkout's root, where a late write would land.
})
// The chat journal stays open on the first test's folder, so no folder goes before the last test.
afterAll(() => removeTempDirs(roots.splice(0)))

type Surface = 'terminal' | 'chat'

/** One run that makes its own workspace; `whileMade` runs once the worktree is on disk. */
async function dispatchRun(
  surface: Surface,
  whileMade: () => void,
  trigger: AutomationRun['trigger'] = 'scheduled'
) {
  let automation: Automation
  const project = programsProject(roots, false, {
    listAutomations: () => [automation],
    listAutomationRuns: () => [run],
    flushPendingOrThrowAsync: async () => {},
    setWorktreeMeta: (_id: string, meta: object) => {
      whileMade()
      return { ...meta }
    }
  })
  paths.userData = join(project.root, 'data')
  mkdirSync(paths.userData)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatch and launch read only these fields.
  automation = {
    id: 'auto-sample',
    name: 'Nightly sample',
    prompt: 'Summarize the sample',
    agentId: 'claude',
    surface: surface === 'chat' ? 'chat' : 'terminal',
    projectId: project.repo.id,
    workspaceMode: 'new_per_run',
    workspaceId: null,
    reuseSession: false,
    baseBranch: 'main',
    setupDecision: 'skip'
  } as unknown as Automation
  // ast-grep-ignore: test-no-wall-clock -- a chat launch refuses a run that waited too long.
  const now = Date.now()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
  const run = {
    id: 'run-sample',
    automationId: automation.id,
    title: 'Nightly sample',
    status: 'pending',
    scheduledFor: now,
    createdAt: now,
    trigger
  } as unknown as AutomationRun
  const { launches } = project.runtime.parts
  const start = async (_selector: string, options: { launchAgent?: string; agent?: string }) => {
    const agent = options.launchAgent ?? options.agent
    if (agent) {
      agents.push(agent)
    }
    return { handle: 'term-sample', tabId: 'tab-sample', worktreeId: 'w', title: null }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only the handle and ids.
  vi.spyOn(launches, 'createTerminal').mockImplementation(start as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
  vi.spyOn(launches, 'launchAgentTerminal').mockImplementation(start as never)
  const target = { ok: true, cwd: project.repo.path, repo: project.repo }
  const launcher: AutomationLauncher = async (request) =>
    surface === 'chat'
      ? launchAutomationChatAgent(project.runtime, { ...request, runs: [] })
      : launchAutomationTerminalAgent(project.runtime, { ...request, runs: [] })
  const onRunRefused = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatch reads only these members.
  const deps = {
    store: {
      getSettings: () => project.runtime.parts.host.requireStore().getSettings(),
      listAutomations: () => [automation],
      listAutomationRuns: () => [run],
      flushPendingOrThrowAsync: async () => {}
    },
    runs: {
      updateRun: (update: object) => Promise.resolve(Object.assign(run, update)),
      trackCompletion: () => () => {}
    },
    isActive: () => true,
    launcher: () => launcher,
    chatDispatcher: launcher,
    botDispatcher: null,
    resolveTarget: () => target,
    onRunRefused,
    runPrecheck: async () => null,
    finishPrecheck: async () => {},
    markDispatchResult: vi.fn(),
    watchRun: vi.fn()
  } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: it reads only the folder and the repo.
  await requestAutomationDispatch(deps, automation, run, target as never)
  const worktrees = git(project.repo.path, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length))
  return { run, made: worktrees.slice(1), onRunRefused }
}

const press = () => {
  pressed = writeForkPauseAll(true, { by: 'test' })
}

// Real git makes a worktree in each case, which a busy machine does slowly.
const GIT_TIMEOUT_MS = 60_000

const HOLDS = [
  ['terminal', 'Pause all pressed', press, 'Paused by pause-all'],
  ['chat', 'Pause all pressed', press, 'Paused by pause-all'],
  ['terminal', 'its cap reached', () => (cap.reached = true), 'Past its daily spend cap'],
  ['chat', 'its cap reached', () => (cap.reached = true), 'Past its daily spend cap']
] as const

it.each(HOLDS)(
  'on the %s surface, %s while the workspace is made: no agent, the workspace kept, and why',
  async (surface, _what, hold, why) => {
    const { run, made, onRunRefused } = await dispatchRun(surface, hold)
    expect(agents).toEqual([])
    expect(made, String(run.error)).toHaveLength(1)
    expect(run.status, String(run.error)).toBe('skipped_unavailable')
    expect(run.error).toContain(why)
    expect(run.error).toContain('is kept, with no agent in it')
    expect(run.workspaceId).toContain(made[0])
    expect(onRunRefused).toHaveBeenCalledWith(expect.anything(), run.error)
  },
  GIT_TIMEOUT_MS
)

it.each(['terminal', 'chat'] as const)(
  'on the %s surface starts the agent in its new workspace when nothing holds it',
  async (surface) => {
    const { made } = await dispatchRun(surface, () => {})
    expect(made).toHaveLength(1)
    expect(agents).toEqual(['claude'])
  },
  GIT_TIMEOUT_MS
)

// Makes a real git worktree, as above.
it(
  "never holds a person's own Run now",
  async () => {
    await dispatchRun('terminal', press, 'manual')
    expect(agents).toEqual(['claude'])
  },
  GIT_TIMEOUT_MS
)
