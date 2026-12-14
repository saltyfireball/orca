// BAD-1759 (FORK.md): an agent's plain `orca worktree create` (and `orca agent launch` into a new
// workspace) runs no repository program in an untrusted project, decided on the host from the
// caller; a person's create and a trusted project's run them as before. The real RPC, runtime and git.
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { RpcDispatchStreamingOptions } from '../../runtime/rpc/dispatch/dispatcher-stream-options'
import { WORKTREE_METHODS } from '../../runtime/rpc/methods/workspaces/worktree'
import { agentLaunchWorkspaceFactory } from '../../runtime/rpc/methods/agent-launch/agent-launch-worktree-creation'
import type { RpcContext } from '../../runtime/rpc/core'
import { WorktreeCreate } from '../../../shared/rpc-contract/workspaces/worktree-create-params'
import { programsProject, type ProgramsProject } from './repo-programs-off.test-support'

const roots: string[] = []
afterEach(async () => {
  await removeTempDirs(roots.splice(0))
})

let requests = 0

async function create(
  p: ProgramsProject,
  caller: Record<string, string>,
  transport?: RpcDispatchStreamingOptions
): Promise<string> {
  const dispatcher = new RpcDispatcher({ runtime: p.runtime, methods: WORKTREE_METHODS })
  const response = await dispatcher.dispatch(
    {
      id: `req-${++requests}`,
      authToken: 'tok',
      method: 'worktree.create',
      // What the CLI sends for a plain create, with no programs-off flag.
      params: { repo: `id:${p.repo.id}`, name: `ws-${requests}`, setupDecision: 'skip', ...caller }
    },
    transport
  )
  if (!response.ok) {
    throw new Error(JSON.stringify(response.error))
  }
  return (response.result as { worktree: { path: string } }).worktree.path
}

const AGENT = { callerAgentMarker: 'CLAUDECODE' }

describe("an agent's plain worktree create (BAD-1759)", () => {
  it('runs no post-checkout hook and no smudge filter in an untrusted project', async () => {
    const p = programsProject(roots, false)
    const path = await create(p, AGENT)
    expect(p.ran()).toEqual([])
    expect(p.content(path)).toBe('stored\n')
  }, 60_000)

  it('runs both in a trusted project, as before', async () => {
    const p = programsProject(roots, true)
    const path = await create(p, AGENT)
    expect(p.ran()).toEqual(['smudge', 'hook'])
    expect(p.content(path)).toBe('SMUDGED\n')
  }, 60_000)

  it("a person's create from the Orca window runs both, as before", async () => {
    const p = programsProject(roots, false)
    const path = await create(p, {}, { caller: { kind: 'desktop' } })
    expect(p.ran()).toEqual(['smudge', 'hook'])
    expect(p.content(path)).toBe('SMUDGED\n')
  }, 60_000)

  it("a person's plain shell runs both, as before", async () => {
    const p = programsProject(roots, false)
    await create(p, {})
    expect(p.ran()).toEqual(['smudge', 'hook'])
  }, 60_000)
})

describe("an agent's launch into a new workspace (BAD-1759)", () => {
  async function launch(p: ProgramsProject, caller: Record<string, string>): Promise<string> {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the create reads only the runtime and the transport caller.
    const context = { runtime: p.runtime, caller: { kind: 'local-cli' } } as RpcContext
    const create = WorktreeCreate.parse({
      repo: `id:${p.repo.id}`,
      name: 'launched',
      setupDecision: 'skip',
      ...caller
    })
    const created = await agentLaunchWorkspaceFactory(context, 'claude').createWorktree({
      create,
      options: {}
    } as never)
    return created.workspacePath ?? ''
  }

  it('runs no repository program in an untrusted project', async () => {
    const p = programsProject(roots, false)
    const path = await launch(p, AGENT)
    expect(p.ran()).toEqual([])
    expect(p.content(path)).toBe('stored\n')
  }, 60_000)

  it("a person's launch runs both, as before", async () => {
    const p = programsProject(roots, false)
    await launch(p, {})
    expect(p.ran()).toEqual(['smudge', 'hook'])
  }, 60_000)
})
