// BAD-2072 (FORK.md "An automation's saved setup approval is a person's"): a person who switches an
// agent's automation off and on, or edits it, does not make the setup hash the agent saved count as
// theirs; approving the setup does. automation.create and automation.update over the real RPC
// dispatcher, runtime and store, then the stored automation launched through the real fork launch
// wrapper, git and the setup runner.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { Automation } from '../../../shared/automations/automation-definition'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { parseOrcaYaml } from '../../../shared/workspace-setup/orca-yaml'
import { getSetupTrustContent } from '../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { createAutomationLaunchGate } from '../../automations/launch/automation-launch-gate'
import { launchAutomationTerminalAgent } from '../../automations/launch/automation-terminal-launch'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RpcCallerIdentity } from '../../runtime/rpc/callers/rpc-caller-identity'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { AUTOMATION_METHODS } from '../../runtime/rpc/methods/automations/automations'
import { hashOrcaHookTrustContent } from '../../workspace-hooks/created-worktree-setup-trust'
import { forkLaunched } from '../launch-defaults/runtime-automation-service-hooks'
import { git, programsProject } from './repo-programs-off.test-support'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

const AGENT_CHAT = '33333333-3333-4333-8333-333333333333'
const WINDOW: RpcCallerIdentity = { kind: 'desktop' }
const roots: string[] = []

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'fork-setup-takeover-'))
  installFakeAppEnvironment({ getPath: () => testState.dir })
})
afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  await removeTempDirs(roots.splice(0))
  vi.restoreAllMocks()
})

async function host() {
  const p = programsProject(roots, false)
  const marker = join(p.root, 'setup-ran')
  const yaml = `scripts:\n  setup: echo ran >> "${marker}"\n`
  writeFileSync(join(p.repo.path, 'orca.yaml'), yaml)
  git(p.repo.path, 'add', 'orca.yaml')
  git(p.repo.path, 'commit', '-qm', 'branch setup')
  const hash = hashOrcaHookTrustContent(getSetupTrustContent(parseOrcaYaml(yaml)))
  const store = await createStore()
  store.addRepo({ ...p.repo, kind: 'git' })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real Store is what the runtime is built on.
  const runtime = new OrcaRuntimeService(store as never)
  const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })
  const call = async (method: string, params: object, caller: RpcCallerIdentity) => {
    const reply = await dispatcher.dispatch(
      { id: method, authToken: 'tok', method, params },
      { caller }
    )
    expect(reply.ok, JSON.stringify(reply)).toBe(true)
    return store.listAutomations()[0]!
  }
  const create = (caller: 'agent' | 'person') =>
    call(
      'automation.create',
      {
        name: 'Nightly sample',
        prompt: 'Summarize the sample',
        agentId: 'claude',
        repo: `id:${p.repo.id}`,
        workspaceMode: 'new_per_run',
        baseBranch: 'main',
        setupDecision: 'run',
        setupTrustHash: hash,
        rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
        dtstart: 0,
        ...(caller === 'agent' ? { callerSessionId: AGENT_CHAT } : {})
      },
      caller === 'agent' ? { kind: 'local-cli' } : WINDOW
    )
  const edit = (id: string, updates: object) => call('automation.update', { id, updates }, WINDOW)
  const toggle = async (id: string) => {
    await edit(id, { enabled: false })
    return edit(id, { enabled: true })
  }

  // The launch stops right after the real create, so no agent starts; the setup is what counts.
  const created = { runner: false }
  const createWorktree = p.runtime.parts.workspaceCreation.createManagedWorktree.bind(
    p.runtime.parts.workspaceCreation
  )
  p.runtime.parts.workspaceCreation.createManagedWorktree = async (args) => {
    created.runner = Boolean((await createWorktree(args)).setup?.runnerScriptPath)
    throw new Error('stopped after the create')
  }
  const setupRuns = async (automation: Automation): Promise<boolean> => {
    const run = { id: 'run-sample', title: automation.name, scheduledFor: 1, createdAt: 1 }
    await forkLaunched(launchAutomationTerminalAgent)(p.runtime, {
      automation,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only these fields.
      run: { ...run, trigger: 'schedule' } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
      target: { ok: true, cwd: p.repo.path, repo: p.repo } as never,
      runs: [],
      gate: createAutomationLaunchGate(() => true)
    }).catch(() => undefined)
    // ast-grep-ignore: test-no-polling-loop -- a skipped setup never writes its marker, so the absence needs a bounded wait
    for (let i = 0; i < 40 && !created.runner && !existsSync(marker); i++) {
      // ast-grep-ignore: test-no-real-time-wait -- the in-process setup hook runs after the reply
      await delay(50)
    }
    return created.runner || existsSync(marker)
  }
  return { create, edit, toggle, setupRuns, hash }
}

// Real git, the runtime and the setup runner: a create can take seconds on a busy host.
describe("a person's switch or edit does not approve the setup an agent saved (BAD-2072)", () => {
  it('runs no setup after the owner switches the automation off and on', async () => {
    const h = await host()
    const made = await h.create('agent')
    expect(made.forkMaker?.kind).toBe('agent')
    const toggled = await h.toggle(made.id)
    expect(toggled.enabled).toBe(true)
    expect(toggled.forkMaker?.kind).toBe('agent')
    expect(await h.setupRuns(toggled)).toBe(false)
  }, 60_000)

  it("drops the agent's hash when the owner takes the automation over with an edit", async () => {
    const h = await host()
    const edited = await h.edit((await h.create('agent')).id, { prompt: 'Summarize it twice' })
    expect(edited.forkMaker?.kind).toBe('owner')
    expect(edited).not.toHaveProperty('setupTrustHash')
    expect(await h.setupRuns(edited)).toBe(false)
  }, 60_000)

  it('runs the setup once the owner approves it, though the hash is the one the agent saved', async () => {
    const h = await host()
    const made = await h.create('agent')
    const approved = await h.edit(made.id, { setupDecision: 'run', setupTrustHash: h.hash })
    expect(approved.forkMaker?.kind).toBe('owner')
    expect(await h.setupRuns(approved)).toBe(true)
  }, 60_000)

  it("keeps the approval of a person's own automation through a switch and an edit", async () => {
    const h = await host()
    const made = await h.create('person')
    await h.toggle(made.id)
    const edited = await h.edit(made.id, { prompt: 'Summarize it twice' })
    expect(edited.setupTrustHash).toBe(h.hash)
    expect(await h.setupRuns(edited)).toBe(true)
  }, 60_000)
})
