// BAD-2047 (FORK.md "An automation's saved setup approval is a person's"): an automation an agent
// saved with the hash of a branch's orca.yaml setup runs no unapproved setup; a person's saved hash
// still runs it. The real fork launch wrapper (forkLaunched, as runtime-automation-service.ts calls
// it), both launch surfaces, the runtime, git and the setup runner.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { parseOrcaYaml } from '../../../shared/workspace-setup/orca-yaml'
import { getSetupTrustContent } from '../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import { hashOrcaHookTrustContent } from '../../workspace-hooks/created-worktree-setup-trust'
import { launchAutomationTerminalAgent } from '../../automations/launch/automation-terminal-launch'
import { launchAutomationChatAgent } from '../../automations/launch/automation-chat-agent-launch'
import { createAutomationLaunchGate } from '../../automations/launch/automation-launch-gate'
import { forkLaunched } from '../launch-defaults/runtime-automation-service-hooks'
import { git, programsProject } from './repo-programs-off.test-support'
import { forkAutomationSetupOfPerson } from './automation-setup-hash'

const roots: string[] = []
afterEach(async () => {
  await removeTempDirs(roots.splice(0))
})

function project(approved: boolean) {
  let approvedHash = ''
  const p = programsProject(roots, false, {
    // The chat create looks the automation up for provenance; an unknown one is skipped.
    listAutomations: () => [],
    getUI: () =>
      approved
        ? { trustedOrcaHooks: { 'repo-sample': { setup: { contentHash: approvedHash } } } }
        : {}
  })
  const setupMarker = join(p.root, 'setup-ran')
  const yaml = `scripts:\n  setup: echo ran >> "${setupMarker}"\n`
  writeFileSync(join(p.repo.path, 'orca.yaml'), yaml)
  git(p.repo.path, 'add', 'orca.yaml')
  git(p.repo.path, 'commit', '-qm', 'branch setup')
  const hash = hashOrcaHookTrustContent(getSetupTrustContent(parseOrcaYaml(yaml)))
  approvedHash = hash
  // The launch stops right after the real create, so no agent starts; the setup is what counts. A
  // create with a startup terminal hands setup to its runner script instead of running it in process.
  const created = { runner: false }
  const create = p.runtime.parts.workspaceCreation.createManagedWorktree.bind(
    p.runtime.parts.workspaceCreation
  )
  p.runtime.parts.workspaceCreation.createManagedWorktree = async (args) => {
    created.runner = Boolean((await create(args)).setup?.runnerScriptPath)
    throw new Error('stopped after the create')
  }
  return { ...p, setupMarker, hash, created }
}

type Project = ReturnType<typeof project>

const AGENT_MAKER = { kind: 'agent', session: 'session-sample' }
// One slot per run, from now: the chat launch dedupes a run id and slot it already launched, and a
// slot fixed in the past never reached the setup on the chat surface here.
// ast-grep-ignore: test-no-wall-clock -- the chat surface reads the slot against the real clock
const SLOT_BASE = Date.now()
let runs = 0
const OWNER_MAKER = { kind: 'owner' }

function request(p: Project, maker: object) {
  const automation = {
    id: 'auto-sample',
    name: 'Nightly sample',
    prompt: 'Summarize the sample',
    agentId: 'claude',
    projectId: p.repo.id,
    workspaceMode: 'new_per_run',
    reuseSession: false,
    baseBranch: 'main',
    setupDecision: 'run',
    setupTrustHash: p.hash,
    forkMaker: maker
  }
  const slot = SLOT_BASE + ++runs * 60_000
  const run = { id: `run-sample-${runs}`, title: 'Nightly sample', scheduledFor: slot }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only these fields.
    automation: automation as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    run: { ...run, createdAt: slot, trigger: 'schedule' } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    target: { ok: true, cwd: p.repo.path, repo: p.repo } as never,
    runs: [],
    gate: createAutomationLaunchGate(() => true)
  }
}

const SURFACES = {
  terminal: forkLaunched(launchAutomationTerminalAgent),
  chat: forkLaunched(launchAutomationChatAgent)
}

async function run(p: Project, maker: object, surface: keyof typeof SURFACES): Promise<boolean> {
  await SURFACES[surface](p.runtime, request(p, maker)).catch(() => undefined)
  // The in-process setup starts before the create returns; a skipped one never writes the marker.
  // ast-grep-ignore: test-no-polling-loop -- a skipped setup never writes its marker, so the absence needs a bounded wait
  for (let i = 0; i < 40 && !p.created.runner && !existsSync(p.setupMarker); i++) {
    // ast-grep-ignore: test-no-real-time-wait -- the in-process setup hook runs after the reply
    await delay(50)
  }
  const ran = existsSync(p.setupMarker) && readFileSync(p.setupMarker, 'utf8').includes('ran')
  return ran || p.created.runner
}

describe("an automation run's saved setup approval (BAD-2047)", () => {
  for (const surface of ['terminal', 'chat'] as const) {
    // Real git, the runtime and the setup runner: a create can take seconds on a busy host.
    it(`on the ${surface} surface runs no setup an agent approved by saving its hash`, async () => {
      expect(await run(project(false), AGENT_MAKER, surface)).toBe(false)
    }, 60_000)

    // Real git, the runtime and the setup runner: a create can take seconds on a busy host.
    it(`on the ${surface} surface runs the setup a person saved, as before`, async () => {
      expect(await run(project(false), OWNER_MAKER, surface)).toBe(true)
    }, 60_000)
  }

  // Real git, the runtime and the setup runner: a create can take seconds on a busy host.
  it("an agent's automation runs setup the host approved", async () => {
    expect(await run(project(true), AGENT_MAKER, 'terminal')).toBe(true)
  }, 60_000)

  it('keeps the hash of a person, and drops it for an agent, a plugin, a service or no maker', () => {
    const saved = (forkMaker: object) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the function reads only the hash and the maker.
      ({ setupTrustHash: 'abc', forkMaker }) as never
    for (const kind of ['owner', 'owner-token', 'legacy']) {
      expect(forkAutomationSetupOfPerson(saved({ kind }))).toHaveProperty('setupTrustHash', 'abc')
    }
    for (const kind of ['agent', 'service', 'unknown', 'orca']) {
      expect(forkAutomationSetupOfPerson(saved({ kind }))).not.toHaveProperty('setupTrustHash')
    }
    const plugin = saved({ kind: 'plugin', name: 'sample-plugin' })
    expect(forkAutomationSetupOfPerson(plugin)).not.toHaveProperty('setupTrustHash')
    // An agent's edit a person allowed (BAD-1592) is still the agent's hash.
    const edited = { setupTrustHash: 'abc', forkMaker: OWNER_MAKER, forkEditedBy: AGENT_MAKER }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    expect(forkAutomationSetupOfPerson(edited as never)).not.toHaveProperty('setupTrustHash')
  })
})
