// BAD-2030 (FORK.md): an agent's create and a worker start run a branch's shared orca.yaml setup
// only when the project is trusted or the host approved that content; a person's create is
// unchanged. The real RPC, runtime, git and setup hook runner.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, describe, expect, it } from 'vitest'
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

const roots: string[] = []
afterEach(async () => {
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
): Promise<{ warning?: string }> {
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
  return response.result as { warning?: string }
}

// The in-process hook starts before the reply; a skipped one never writes the marker.
async function setupRan(p: Project): Promise<boolean> {
  for (let i = 0; i < 40 && !existsSync(p.setupMarker); i++) {
    await delay(50)
  }
  return existsSync(p.setupMarker) && readFileSync(p.setupMarker, 'utf8').includes('ran')
}

const AGENT = { callerAgentMarker: 'CLAUDECODE' }

describe("an agent's worktree create with a branch's orca.yaml setup (BAD-2030)", () => {
  it('makes the workspace, skips unapproved setup and says how to approve it', async () => {
    const p = project('untrusted')
    const result = await create(p, AGENT)
    expect(await setupRan(p)).toBe(false)
    expect(result.warning).toContain(FORK_AGENT_SETUP_SKIPPED)
  }, 60_000)

  it('skips with --setup run too, and with an approval hash the agent sent itself', async () => {
    const p = project('untrusted')
    await create(p, { ...AGENT, setupDecision: 'run', approvedSetupHash: p.hash })
    expect(await setupRan(p)).toBe(false)
  }, 60_000)

  it('skips when the host approved other content', async () => {
    const p = project('approved-other')
    await create(p, AGENT)
    expect(await setupRan(p)).toBe(false)
  }, 60_000)

  it('runs when the host approved this content', async () => {
    const p = project('approved')
    const result = await create(p, AGENT)
    expect(await setupRan(p)).toBe(true)
    expect(result.warning ?? '').not.toContain(FORK_AGENT_SETUP_SKIPPED)
  }, 60_000)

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
      db: { recordWorkerStage: () => {} } as never,
      dispatchId: 'ctx_sample',
      requestedWorktree: 'new-top-level',
      target: { repoSelector: `id:${p.repo.id}` },
      params: { name: 'worker-one', from: 'term_sample', setup: 'run' },
      agent: 'claude',
      withAgentTerminal: false,
      effects: []
    })
  }

  it('skips unapproved setup and reports the skip', async () => {
    const p = project('untrusted')
    const started = await workerStart(p)
    expect(started.setupReceipt.state).toBe('skipped')
    expect(await setupRan(p)).toBe(false)
  }, 60_000)

  it('runs approved setup', async () => {
    const p = project('approved')
    const started = await workerStart(p)
    expect(started.setupReceipt.state).not.toBe('skipped')
  }, 60_000)
})

describe('the setup request of an automation run or a restore (BAD-2030)', () => {
  const runtime = (ui: object) => ({ getUIState: () => ui, listRepos: () => [{ id: 'r' }] })
  const unattended = { setupDecision: 'run' as const, forkRepoProgramsOff: true as const }

  it('setup run with no saved hash gets only the host approvals', () => {
    expect(forkAgentSetupRequest(unattended, runtime({}), { id: 'r' })).toMatchObject({
      approvedSetupHashes: []
    })
    const approved = { trustedOrcaHooks: { r: { setup: { contentHash: 'abc' } } } }
    expect(forkAgentSetupRequest(unattended, runtime(approved), { id: 'r' })).toMatchObject({
      approvedSetupHashes: ['abc']
    })
  })

  it('a trusted project, a saved hash and a person are left as they asked', () => {
    const trusted = runtime({ trustedOrcaHooks: { r: { all: true } } })
    expect(forkAgentSetupRequest(unattended, trusted, { id: 'r' })).toBe(unattended)
    const saved = { ...unattended, approvedSetupHash: 'abc' }
    expect(forkAgentSetupRequest(saved, runtime({}), { id: 'r' })).toBe(saved)
    const person = { setupDecision: 'run' as const }
    expect(forkAgentSetupRequest(person, runtime({}), { id: 'r' })).toBe(person)
  })
})
