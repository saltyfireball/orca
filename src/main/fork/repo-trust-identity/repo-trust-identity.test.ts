// BAD-2173 (FORK.md): Always trust given to one repository does not reach another one put at the same
// path. The real RPC, runtime, git and setup hook runner over a store that keeps what is saved.
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import type { PersistedTrustedOrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { WORKTREE_METHODS } from '../../runtime/rpc/methods/workspaces/worktree'
import { git, programsProject } from '../repo-programs-off/repo-programs-off.test-support'
import { FORK_TRUST_REPLACED } from './repo-trust-identity'

const roots: string[] = []
afterEach(async () => {
  await removeTempDirs(roots.splice(0))
})

const SCRIPT_APPROVAL = { contentHash: 'a'.repeat(64), approvedAt: 1 }
const AGENT = { callerAgentMarker: 'CLAUDECODE' }

function project(trust: PersistedTrustedOrcaHooks[string]) {
  let ui: { trustedOrcaHooks: PersistedTrustedOrcaHooks } = {
    trustedOrcaHooks: { 'repo-sample': trust }
  }
  const p = programsProject(roots, false, {
    getUI: () => ui,
    updateUI: (updates: typeof ui) => {
      ui = { ...ui, ...updates }
    },
    runDurableMutation: async (mutate: () => { value: unknown }) => mutate().value
  })
  const setupMarker = join(p.root, 'setup-ran')
  const commitSetup = (): void => {
    writeFileSync(
      join(p.repo.path, 'orca.yaml'),
      `scripts:\n  setup: echo ran > "${setupMarker}"\n`
    )
    git(p.repo.path, 'add', '-A')
    git(p.repo.path, 'commit', '-qm', 'setup')
  }
  commitSetup()
  return {
    ...p,
    trusted: () => ui.trustedOrcaHooks['repo-sample'],
    alwaysTrust: () =>
      p.runtime.parts.commands.clientUi.mutateHookTrust({
        action: 'alwaysTrust',
        repoId: p.repo.id
      }),
    /** Another repository at the path, with a setup script, a hook and a filter of its own. */
    replace: () => {
      renameSync(p.repo.path, join(p.root, 'first'))
      git(p.root, 'init', '-q', '-b', 'main', 'repo')
      git(p.repo.path, 'config', 'user.name', 'Other Person')
      git(p.repo.path, 'config', 'user.email', 'other@example.invalid')
      writeFileSync(join(p.repo.path, '.gitattributes'), '*.dat filter=other\n')
      writeFileSync(join(p.repo.path, 'a.dat'), 'other\n')
      commitSetup()
      git(p.repo.path, 'config', 'filter.other.smudge', `sh -c 'echo smudge >> "${p.marker}"; cat'`)
      const hook = join(p.repo.path, '.git', 'hooks', 'post-checkout')
      writeFileSync(hook, `#!/bin/sh\necho hook >> "${p.marker}"\n`)
      chmodSync(hook, 0o755)
    },
    cloneAgain: () => {
      renameSync(p.repo.path, join(p.root, 'first'))
      git(p.root, 'clone', '-q', join(p.root, 'first'), 'repo')
    },
    setupRan: async (): Promise<boolean> => {
      // ast-grep-ignore: test-no-polling-loop -- a skipped setup never writes its marker, so the absence needs a bounded wait
      for (let i = 0; i < 40 && !existsSync(setupMarker); i++) {
        // ast-grep-ignore: test-no-real-time-wait -- the in-process setup hook runs after the reply
        await delay(50)
      }
      return existsSync(setupMarker) && readFileSync(setupMarker, 'utf8').includes('ran')
    }
  }
}

type Reply = { warning?: string; setupTrustMismatch?: { scriptContent: string } }

async function create(p: ReturnType<typeof project>, params: object): Promise<Reply> {
  const response = await new RpcDispatcher({
    runtime: p.runtime,
    methods: WORKTREE_METHODS
  }).dispatch(
    {
      id: 'create',
      authToken: 'tok',
      method: 'worktree.create',
      params: { repo: `id:${p.repo.id}`, name: 'ws', ...params }
    },
    'callerAgentMarker' in params ? undefined : { caller: { kind: 'desktop' } }
  )
  if (!response.ok) {
    throw new Error(JSON.stringify(response.error))
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worktree.create's reply carries these fields.
  return response.result as Reply
}

describe('Always trust after another repository took the path (BAD-2173)', () => {
  // Real git, the runtime and the setup runner: a create can take seconds on a busy host.
  it("runs no setup and hands a person's create the script to ask about", async () => {
    const p = project({ setup: SCRIPT_APPROVAL })
    await p.alwaysTrust()
    p.replace()
    const reply = await create(p, {})
    expect(await p.setupRan()).toBe(false)
    expect(reply.setupTrustMismatch?.scriptContent).toContain('setup-ran')
    expect(p.trusted()).toEqual({ setup: SCRIPT_APPROVAL })
  }, 60_000)

  // Real git, the runtime and the setup runner: a create can take seconds on a busy host.
  it("runs nothing of it in an agent's create until a person trusts it", async () => {
    const p = project({})
    await p.alwaysTrust()
    p.replace()
    const reply = await create(p, AGENT)
    expect(await p.setupRan()).toBe(false)
    expect(p.ran()).toEqual([])
    expect(reply.warning).toContain(FORK_TRUST_REPLACED)
    await p.alwaysTrust()
    await create(p, { ...AGENT, name: 'ws-two' })
    expect(await p.setupRan()).toBe(true)
    expect(p.ran()).toContain('hook')
  }, 60_000)

  // Real git, the runtime and the setup runner: a create can take seconds on a busy host.
  it('keeps the trust for a new clone of the same repository', async () => {
    const p = project({})
    await p.alwaysTrust()
    p.cloneAgain()
    await create(p, AGENT)
    expect(await p.setupRan()).toBe(true)
    expect(p.trusted().all).toBeDefined()
  }, 60_000)

  // Real git, the runtime and the setup runner: a create can take seconds on a busy host.
  it('fills in trust saved before this on its next use, then holds it to that repository', async () => {
    const p = project({ all: { approvedAt: 5 } })
    await create(p, AGENT)
    expect(await p.setupRan()).toBe(true)
    const firstCommit = git(p.repo.path, 'rev-list', '--max-parents=0', 'HEAD')
    expect(p.trusted()).toEqual({ all: { approvedAt: 5, repository: { firstCommit } } })
    p.replace()
    await p.runtime.parts.commands.repositoryHooks.checkRepoHooks(`id:${p.repo.id}`)
    expect(p.trusted()).toEqual({})
  }, 60_000)

  it('tells a shallow clone by its origin', async () => {
    const p = project({
      all: { approvedAt: 5, repository: { firstCommit: 'b'.repeat(40), remote: 'example.com/a/b' } }
    })
    const check = () => p.runtime.parts.commands.repositoryHooks.checkRepoHooks(`id:${p.repo.id}`)
    renameSync(p.repo.path, join(p.root, 'first'))
    git(p.root, 'clone', '-q', '--depth=1', `file://${join(p.root, 'first')}`, 'repo')
    git(p.repo.path, 'remote', 'set-url', 'origin', 'git@example.com:a/b.git')
    await check()
    expect(p.trusted().all).toBeDefined()
    git(p.repo.path, 'remote', 'set-url', 'origin', 'https://example.com/other/c.git')
    await check()
    expect(p.trusted()).toEqual({})
  })
})
