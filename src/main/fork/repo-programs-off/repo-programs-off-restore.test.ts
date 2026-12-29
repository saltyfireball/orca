// BAD-2192 (FORK.md): a restore from the archive follows a create's rule: an agent's checkout in a
// project nobody trusted runs no repository program, and the trust is settled before the checkout.
// The real RPC, runtime and git over a store that keeps what is saved. BAD-2231: so does a restore from
// a removed workspace's snapshot.
import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import type { PersistedTrustedOrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { FORK_WORKTREE_SNAPSHOT_METHODS } from '../../runtime/rpc/methods/fork/fork-worktree-snapshots'
import { WORKTREE_ARCHIVE_METHODS } from '../../runtime/rpc/methods/workspaces/worktree-archive-methods'
import {
  forkSnapshotBeforeWorktreeRemoval,
  installForkWorktreeSnapshots
} from '../worktree-snapshots/worktree-snapshot-service'
import { git, programsProject, type ProgramsProject } from './repo-programs-off.test-support'

const roots: string[] = []
afterEach(async () => {
  await removeTempDirs(roots.splice(0))
})

const AGENT = { callerAgentMarker: 'CLAUDECODE' }

function project() {
  let ui: { trustedOrcaHooks: PersistedTrustedOrcaHooks } = { trustedOrcaHooks: {} }
  const meta: Record<string, WorktreeMeta> = {}
  let known = true
  const p: ProgramsProject = programsProject(roots, false, {
    getRepos: () => (known ? [p.repo] : []),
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
  // Runs on every branch the restore writes, besides the checkout's own hook.
  const refHook = join(p.repo.path, '.git', 'hooks', 'reference-transaction')
  const nameHooks = () => {
    writeFileSync(refHook, `#!/bin/sh\necho ref-hook >> "${p.marker}"\n`)
    chmodSync(refHook, 0o755)
    git(p.repo.path, 'config', 'hook.sample.event', 'post-checkout')
    git(p.repo.path, 'config', 'hook.sample.command', `echo config-hook >> "${p.marker}"`)
  }
  return {
    ...p,
    nameHooks,
    alwaysTrust: () =>
      p.runtime.parts.commands.clientUi.mutateHookTrust({
        action: 'alwaysTrust',
        repoId: p.repo.id
      }),
    /** Orca has no project for the repository any more, as for a multi-repo workspace's companion. */
    forgetProject: () => {
      known = false
    },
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
    },
    /** Snapshots and removes a workspace with unsaved work, then `orca worktree restore`s it. */
    restoreSnapshot: async (caller: object, repo?: string) => {
      installForkWorktreeSnapshots({ getSettings: () => ({}) })
      const path = join(p.root, 'ws', 'removed')
      git(p.repo.path, 'worktree', 'add', '-q', '-b', 'removed', path)
      writeFileSync(join(path, 'notes.txt'), 'unsaved work\n')
      await forkSnapshotBeforeWorktreeRemoval(p.repo.path, path, false)
      git(p.repo.path, 'worktree', 'remove', '--force', path)
      // The set-up above ran the programs too.
      rmSync(p.marker, { force: true })
      const dispatcher = new RpcDispatcher({
        runtime: p.runtime,
        methods: FORK_WORKTREE_SNAPSHOT_METHODS
      })
      const send = async (method: string, params: object) => {
        const response = await dispatcher.dispatch(
          { id: 'snapshot', authToken: 'tok', method, params },
          'callerAgentMarker' in caller ? undefined : { caller: { kind: 'desktop' } }
        )
        if (!response.ok) {
          throw new Error(JSON.stringify(response.error))
        }
        return response.result
      }
      const scope = repo ? { repo } : {}
      const listed = await send('fork.worktreeSnapshots.list', scope)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list's reply carries these fields.
      const [{ id }] = (listed as { snapshots: { id: string }[] }).snapshots
      const restored = await send('fork.worktreeSnapshots.restore', { id, ...scope, ...caller })
      expect(readFileSync(join(path, 'notes.txt'), 'utf8')).toBe('unsaved work\n')
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the restore's reply carries this field.
      return { note: (restored as { note: string | null }).note }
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

// Each case runs dozens of real git processes, slow when other test files run beside it.
describe('restoring a removed workspace from its snapshot (BAD-2231)', { timeout: 60_000 }, () => {
  it("an agent's restore in an untrusted project runs no hook and says so", async () => {
    const p = project()
    p.nameHooks()
    const { note } = await p.restoreSnapshot(AGENT)
    expect(p.ran()).toEqual([])
    expect(note).toContain('hooks and filters were left off')
  })

  it('the same for a repository that is no project, named by its path', async () => {
    const p = project()
    p.nameHooks()
    await p.alwaysTrust()
    p.forgetProject()
    const { note } = await p.restoreSnapshot(AGENT, p.repo.path)
    expect(p.ran()).toEqual([])
    expect(note).toContain('hooks and filters were left off')
  })

  it('the same after another repository was put at a trusted path', async () => {
    const p = project()
    await p.alwaysTrust()
    p.replace()
    const { note } = await p.restoreSnapshot(AGENT)
    expect(p.ran()).toEqual([])
    expect(p.trusted()).toBeUndefined()
    expect(note).toContain('hooks and filters were left off')
  })

  it("a person's restore and an agent's in a trusted project run the hooks, as before", async () => {
    const person = project()
    person.nameHooks()
    expect((await person.restoreSnapshot({})).note).toBeNull()
    expect(person.ran()).toEqual(expect.arrayContaining(['hook', 'ref-hook']))

    const trusted = project()
    trusted.nameHooks()
    await trusted.alwaysTrust()
    expect((await trusted.restoreSnapshot(AGENT)).note).toBeNull()
    expect(trusted.ran()).toEqual(expect.arrayContaining(['hook', 'ref-hook']))
  })
})
