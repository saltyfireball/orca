// BAD-2192 (FORK.md): a restore from the archive follows a create's rule: an agent's checkout in a
// project nobody trusted runs no repository program, and the trust is settled before the checkout.
// The real RPC, runtime and git over a store that keeps what is saved.
import { chmodSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import type { PersistedTrustedOrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { WORKTREE_ARCHIVE_METHODS } from '../../runtime/rpc/methods/workspaces/worktree-archive-methods'
import { git, programsProject } from './repo-programs-off.test-support'

const roots: string[] = []
afterEach(async () => {
  await removeTempDirs(roots.splice(0))
})

const AGENT = { callerAgentMarker: 'CLAUDECODE' }

function project() {
  let ui: { trustedOrcaHooks: PersistedTrustedOrcaHooks } = { trustedOrcaHooks: {} }
  const meta: Record<string, WorktreeMeta> = {}
  const p = programsProject(roots, false, {
    getUI: () => ui,
    updateUI: (updates: typeof ui) => {
      ui = { ...ui, ...updates }
    },
    runDurableMutation: async (mutate: () => { value: unknown }) => mutate().value,
    getWorktreeMeta: (id: string) => meta[id],
    getWorktreeMetaForHost: (id: string) => meta[id],
    getAllWorktreeMeta: () => meta,
    setWorktreeMeta: (target: string | { id: string }, patch: Partial<WorktreeMeta>) => {
      const id = typeof target === 'string' ? target : target.id
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the archive reads only the fields set here.
      meta[id] = { ...meta[id], ...patch } as WorktreeMeta
      return meta[id]
    }
  })
  return {
    ...p,
    alwaysTrust: () =>
      p.runtime.parts.commands.clientUi.mutateHookTrust({
        action: 'alwaysTrust',
        repoId: p.repo.id
      }),
    trusted: () => ui.trustedOrcaHooks[p.repo.id]?.all,
    /** Another repository at the path, with a hook of its own. */
    replace: () => {
      renameSync(p.repo.path, join(p.root, 'first'))
      git(p.root, 'init', '-q', '-b', 'main', 'repo')
      git(p.repo.path, 'config', 'user.name', 'Other Person')
      git(p.repo.path, 'config', 'user.email', 'other@example.invalid')
      writeFileSync(join(p.repo.path, 'a.dat'), 'other\n')
      git(p.repo.path, 'add', '-A')
      git(p.repo.path, 'commit', '-qm', 'other')
      const hook = join(p.repo.path, '.git', 'hooks', 'post-checkout')
      writeFileSync(hook, `#!/bin/sh\necho hook >> "${p.marker}"\n`)
      chmodSync(hook, 0o755)
    },
    /** Restores an archived workspace: its branch kept, its folder gone, its row marked archived. */
    restore: async (caller: object, sparse?: string[]) => {
      const path = join(p.root, 'ws', 'feature')
      git(p.repo.path, 'branch', 'feature')
      const id = `${p.repo.id}::${path}`
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the archive reads only the fields set here.
      meta[id] = {
        isArchived: true,
        archivedCheckout: { branch: 'feature', archivedAt: 1 },
        ...(sparse ? { sparseDirectories: sparse } : {})
      } as WorktreeMeta
      const response = await new RpcDispatcher({
        runtime: p.runtime,
        methods: WORKTREE_ARCHIVE_METHODS
      }).dispatch(
        {
          id: 'restore',
          authToken: 'tok',
          method: 'worktree.restore',
          params: { worktree: `id:${id}`, setupDecision: 'skip', ...caller }
        },
        'callerAgentMarker' in caller ? undefined : { caller: { kind: 'desktop' } }
      )
      if (!response.ok) {
        throw new Error(JSON.stringify(response.error))
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worktree.restore's reply carries this field.
      return { path, warning: (response.result as { warning?: string }).warning }
    }
  }
}

// Each case runs dozens of real git processes, slow when other test files run beside it.
describe('restoring an archived workspace (BAD-2192)', { timeout: 60_000 }, () => {
  it("an agent's restore in an untrusted project runs no hook or filter and says so", async () => {
    const p = project()
    const { path, warning } = await p.restore(AGENT)
    expect(p.ran()).toEqual([])
    expect(p.content(path)).toBe('stored\n')
    expect(warning).toContain('hooks and filters were left off')
  })

  it('the same for a sparse checkout', async () => {
    const p = project()
    const { path } = await p.restore(AGENT, ['docs'])
    expect(p.ran()).toEqual([])
    expect(p.content(path)).toBe('stored\n')
  })

  it('the same after another repository was put at a trusted path', async () => {
    const p = project()
    await p.alwaysTrust()
    p.replace()
    const { warning } = await p.restore(AGENT)
    expect(p.ran()).toEqual([])
    expect(p.trusted()).toBeUndefined()
    expect(warning).toContain('hooks and filters were left off')
  })

  it("a person's restore and an agent's in a trusted project run both, as before", async () => {
    const person = project()
    expect((await person.restore({})).warning).toBeUndefined()
    expect(person.ran()).toEqual(['smudge', 'hook'])

    const trusted = project()
    await trusted.alwaysTrust()
    expect((await trusted.restore(AGENT)).warning).toBeUndefined()
    expect(trusted.ran()).toEqual(['smudge', 'hook'])
  })
})
