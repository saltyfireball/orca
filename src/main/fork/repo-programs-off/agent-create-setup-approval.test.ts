// BAD-2030 (FORK.md): an agent's create and a worker start run a branch's shared orca.yaml setup
// only when the project is trusted or the host approved that content; a person's create is
// unchanged. The real RPC, runtime, git and setup hook runner. BAD-2058: worktree.runApprovedSetup
// runs a skipped setup for an agent only with the host's approval or a person's yes.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, describe, expect, it } from 'vitest'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { parseOrcaYaml } from '../../../shared/workspace-setup/orca-yaml'
import { getSetupTrustContent } from '../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import { hashOrcaHookTrustContent } from '../../workspace-hooks/created-worktree-setup-trust'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { RpcDispatchStreamingOptions } from '../../runtime/rpc/dispatch/dispatcher-stream-options'
import { WORKTREE_METHODS } from '../../runtime/rpc/methods/workspaces/worktree'
import { createWorkerWorktree } from '../../runtime/rpc/methods/orchestration/worker/start/placement/worker-worktree-creation'
import { git, programsProject } from './repo-programs-off.test-support'
import { FORK_AGENT_SETUP_SKIPPED, forkAgentSetupRequest } from './agent-setup-approval'
import { withFlatStores } from '../flat-runtime.test-fixture'
import { setForkPairingPersonConfirm } from '../pairing-person/pairing-person-gate'

const roots: string[] = []
afterEach(async () => {
  setForkPairingPersonConfirm(null)
  await removeTempDirs(roots.splice(0))
})

type Trust = 'untrusted' | 'trusted' | 'approved' | 'approved-other'

// The store reads the approval when the create asks, so the hash can be set after the commit.
let approvedHash = ''

function trustStore(trust: Trust): Record<string, unknown> {
  if (trust === 'untrusted' || trust === 'trusted') {
    return {}
  }
  return {
    getUI: () => ({ trustedOrcaHooks: { 'repo-sample': { setup: { contentHash: approvedHash } } } })
  }
}

function project(trust: Trust) {
  const p = programsProject(roots, trust === 'trusted', trustStore(trust))
  const setupMarker = join(p.root, 'setup-ran')
  const yaml = `scripts:\n  setup: echo ran >> "${setupMarker}"\n`
  writeFileSync(join(p.repo.path, 'orca.yaml'), yaml)
  git(p.repo.path, 'add', 'orca.yaml')
  git(p.repo.path, 'commit', '-qm', 'branch setup')
  const hash = hashOrcaHookTrustContent(getSetupTrustContent(parseOrcaYaml(yaml)))
  approvedHash = trust === 'approved' ? hash : 'f'.repeat(64)
  return { ...p, setupMarker, hash }
}

type Project = ReturnType<typeof project>

let requests = 0

async function create(
  p: Project,
  params: Record<string, unknown>,
  transport?: RpcDispatchStreamingOptions
): Promise<{ warning?: string; worktree: { id: string } }> {
  const dispatcher = new RpcDispatcher({ runtime: p.runtime, methods: WORKTREE_METHODS })
  const response = await dispatcher.dispatch(
    {
      id: `req-${++requests}`,
      authToken: 'tok',
      method: 'worktree.create',
      params: { repo: `id:${p.repo.id}`, name: `ws-${requests}`, ...params }
    },
    transport
  )
  if (!response.ok) {
    throw new Error(JSON.stringify(response.error))
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worktree.create's reply carries the workspace and any warning.
  return response.result as { warning?: string; worktree: { id: string } }
}

// The in-process hook starts before the reply; a skipped one never writes the marker.
async function setupRan(p: Project): Promise<boolean> {
  // ast-grep-ignore: test-no-polling-loop -- a skipped setup never writes its marker, so the absence needs a bounded wait
  for (let i = 0; i < 40 && !existsSync(p.setupMarker); i++) {
    // ast-grep-ignore: test-no-real-time-wait -- the in-process setup hook runs after the reply
    await delay(50)
  }
  return existsSync(p.setupMarker) && readFileSync(p.setupMarker, 'utf8').includes('ran')
}

const AGENT = { callerAgentMarker: 'CLAUDECODE' }

describe("an agent's worktree create with a branch's orca.yaml setup (BAD-2030)", () => {
  // Real git, the runtime and the setup runner: a create can take seconds on a busy host.
  it('makes the workspace, skips unapproved setup and says how to approve it', async () => {
    const p = project('untrusted')
    const result = await create(p, AGENT)
    expect(await setupRan(p)).toBe(false)
    expect(result.warning).toContain(FORK_AGENT_SETUP_SKIPPED)
  }, 60_000)

  // Real git, the runtime and the setup runner: a create can take seconds on a busy host.
  it('skips with --setup run too, and with an approval hash the agent sent itself', async () => {
    const p = project('untrusted')
    await create(p, { ...AGENT, setupDecision: 'run', approvedSetupHash: p.hash })
    expect(await setupRan(p)).toBe(false)
  }, 60_000)

  // Real git, the runtime and the setup runner: a create can take seconds on a busy host.
  it('skips when the host approved other content', async () => {
    const p = project('approved-other')
    await create(p, AGENT)
    expect(await setupRan(p)).toBe(false)
  }, 60_000)

  // Real git, the runtime and the setup runner: a create can take seconds on a busy host.
  it('runs when the host approved this content', async () => {
    const p = project('approved')
    const result = await create(p, AGENT)
    expect(await setupRan(p)).toBe(true)
    expect(result.warning ?? '').not.toContain(FORK_AGENT_SETUP_SKIPPED)
  }, 60_000)

  // Real git, the runtime and the setup runner: a create can take seconds on a busy host.
  it('runs in a trusted project', async () => {
    const p = project('trusted')
    await create(p, AGENT)
    expect(await setupRan(p)).toBe(true)
  }, 60_000)

  // Since v1.4.317 (upstream #74385) a create that sends no hash skips unapproved shared setup for
  // anyone; the window sends the hash of the setup the person allowed, and an agent's is dropped.
  it("a person's create from the Orca window runs the setup they allowed, as before", async () => {
    const p = project('untrusted')
    await create(p, { approvedSetupHash: p.hash }, { caller: { kind: 'desktop' } })
    expect(await setupRan(p)).toBe(true)
  }, 60_000)
})

describe('a worker start with --setup run (BAD-2030)', () => {
  async function workerStart(p: Project) {
    return createWorkerWorktree({
      runtime: p.runtime,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: creation records only worker stages.
      db: withFlatStores({ recordWorkerStage: () => {} }) as never,
      dispatchId: 'ctx_sample',
      requestedWorktree: 'new-top-level',
      target: { repoSelector: `id:${p.repo.id}` },
      params: { name: 'worker-one', from: 'term_sample', setup: 'run' },
      agent: 'claude',
      terminalTitle: 'worker',
      withAgentTerminal: false,
      effects: []
    })
  }

  // Real git, the runtime and the setup runner: a create can take seconds on a busy host.
  it('skips unapproved setup and reports the skip', async () => {
    const p = project('untrusted')
    const started = await workerStart(p)
    expect(started.setupReceipt.state).toBe('skipped')
    expect(await setupRan(p)).toBe(false)
  }, 60_000)

  // Real git, the runtime and the setup runner: a create can take seconds on a busy host.
  it('runs approved setup', async () => {
    const p = project('approved')
    const started = await workerStart(p)
    expect(started.setupReceipt.state).not.toBe('skipped')
  }, 60_000)
})

describe('the setup request of an automation run or a restore (BAD-2030)', () => {
  const runtime = (
    trust: ReturnType<OrcaRuntimeService['parts']['commands']['getCommittedTrustedOrcaHooks']>
  ) => ({
    parts: {
      commands: { getCommittedTrustedOrcaHooks: () => trust },
      catalog: { listRepos: () => [{ id: 'r' }] }
    }
  })
  const unattended = { setupDecision: 'run' as const, forkRepoProgramsOff: true as const }

  it('setup run with no saved hash gets only the host approvals', () => {
    expect(forkAgentSetupRequest(unattended, runtime({}), { id: 'r' })).toMatchObject({
      approvedSetupHashes: []
    })
    const approved = { r: { setup: { contentHash: 'abc', approvedAt: 1 } } }
    expect(forkAgentSetupRequest(unattended, runtime(approved), { id: 'r' })).toMatchObject({
      approvedSetupHashes: ['abc']
    })
  })

  it('a trusted project, a saved hash and a person are left as they asked', () => {
    const trusted = runtime({ r: { all: { approvedAt: 1 } } })
    expect(forkAgentSetupRequest(unattended, trusted, { id: 'r' })).toBe(unattended)
    const saved = { ...unattended, approvedSetupHash: 'abc' }
    expect(forkAgentSetupRequest(saved, runtime({}), { id: 'r' })).toBe(saved)
    const person = { setupDecision: 'run' as const }
    expect(forkAgentSetupRequest(person, runtime({}), { id: 'r' })).toBe(person)
  })
})

describe("worktree.runApprovedSetup after an agent's create skipped the setup (BAD-2058)", () => {
  // The setup's terminal is the one stand-in: a test host has no window to open it in, so the
  // runner script handed to it is what would run.
  function started(p: Project): string[] {
    const scripts: string[] = []
    p.runtime.parts.workspaceCreation.provisionManagedWorktreeTerminals = async (args) => {
      scripts.push(args.setup?.runnerScriptPath ?? '')
      return { setupSpawned: Boolean(args.setup), setupTerminalHandle: null }
    }
    return scripts
  }

  async function runApproved(
    p: Project,
    worktreeId: string,
    caller: RpcDispatchStreamingOptions['caller']
  ) {
    const dispatcher = new RpcDispatcher({ runtime: p.runtime, methods: WORKTREE_METHODS })
    return dispatcher.dispatch(
      {
        id: `req-${++requests}`,
        authToken: 'tok',
        method: 'worktree.runApprovedSetup',
        // The hash the create's reply named: the sha256 of the setup text the agent can read.
        params: { worktree: `id:${worktreeId}`, approvedSetupHash: p.hash }
      },
      { caller }
    )
  }

  // Real git, the runtime and the setup runner: a create can take seconds on a busy host.
  it("refuses the agent's own hash on a host with no window, and runs nothing", async () => {
    const p = project('untrusted')
    const created = await create(p, AGENT)
    const scripts = started(p)
    const response = await runApproved(p, created.worktree.id, { kind: 'local-cli' })
    expect(response.ok).toBe(false)
    expect(JSON.stringify(response)).toContain('needs a person')
    expect(scripts).toEqual([])
    expect(await setupRan(p)).toBe(false)
  }, 60_000)

  // Real git, the runtime and the setup runner: a create can take seconds on a busy host.
  it('asks a person, and runs nothing when they do not allow it', async () => {
    const p = project('untrusted')
    const created = await create(p, AGENT)
    const scripts = started(p)
    const asks: string[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask.action)
      return false
    })
    expect((await runApproved(p, created.worktree.id, { kind: 'local-cli' })).ok).toBe(false)
    expect(asks).toEqual(['run-approved-setup'])
    expect(scripts).toEqual([])
  }, 60_000)

  // Real git, the runtime and the setup runner: a create can take seconds on a busy host.
  it("runs once a person allows it, and at once from a person's window", async () => {
    const p = project('untrusted')
    const created = await create(p, AGENT)
    const scripts = started(p)
    setForkPairingPersonConfirm(async () => true)
    const allowed = await runApproved(p, created.worktree.id, { kind: 'local-cli' })
    expect(allowed).toMatchObject({ ok: true, result: { status: 'started' } })
    setForkPairingPersonConfirm(null)
    const window = await runApproved(p, created.worktree.id, { kind: 'desktop' })
    expect(window).toMatchObject({ ok: true, result: { status: 'started' } })
    expect(scripts).toHaveLength(2)
    expect(scripts.every(Boolean)).toBe(true)
  }, 60_000)

  // Real git, the runtime and the setup runner: a create can take seconds on a busy host.
  it('runs for an agent at once when the host approved this content', async () => {
    const p = project('approved')
    const created = await create(p, { approvedSetupHash: p.hash }, { caller: { kind: 'desktop' } })
    const scripts = started(p)
    const response = await runApproved(p, created.worktree.id, { kind: 'local-cli' })
    expect(response).toMatchObject({ ok: true, result: { status: 'started' } })
    expect(scripts).toHaveLength(1)
  }, 60_000)
})
