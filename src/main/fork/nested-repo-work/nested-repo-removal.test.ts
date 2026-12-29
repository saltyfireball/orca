// BAD-2120: real repositories, the real runtime removal and the real waiver. The snapshot before a
// delete records a nested clone as one link, so only the refusal keeps its files.
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { mergeWorktreeMetaForWrite } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import { loadWorktreeRemovalRecords } from '../../workspaces/removal/worktree-background-removal'
import { installForkWorktreeSnapshots } from '../worktree-snapshots/worktree-snapshot-service'
import { forkRefuseCompanionNestedRepoWork } from './companion-nested-repo-work'
import { readNestedRepoWork } from './nested-repo-work'
import {
  forkWithCallerNestedRepoWaiver,
  forkWithPersonNestedRepoWaiver
} from './nested-repo-waiver'

installRealWorkerThreadChildProcesses()

const FORCE = { force: true, allowUnverifiedPtyStop: true, forkDeleteNestedRepos: true }

let scratch: string
let repoPath: string
let checkout: string
let remote: string

async function git(cwd: string, ...args: string[]): Promise<string> {
  const identity = ['-c', 'user.name=Orca', '-c', 'user.email=test@example.invalid']
  const allowed = ['-c', 'protocol.file.allow=always']
  const result = await runProcess({ program: 'git', args: [...identity, ...allowed, ...args], cwd })
  expect(result.code, result.stderr).toBe(0)
  return result.stdout
}

async function clone(path: string, ...args: string[]): Promise<string> {
  const target = join(checkout, path)
  await git(scratch, 'clone', '-q', ...args, `file://${remote}`, target)
  return target
}

const work = (skipSubmodules = false) =>
  readNestedRepoWork(checkout, { signal: AbortSignal.timeout(20_000), skipSubmodules })

beforeEach(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-nested-repo-')))
  repoPath = join(scratch, 'repo')
  checkout = join(scratch, 'checkout')
  remote = join(scratch, 'remote')
  for (const path of [repoPath, remote]) {
    await mkdir(path)
    await git(path, 'init', '-q', '-b', 'main')
    await writeFile(join(path, '.gitignore'), 'private/\nnode_modules/\n')
    await git(path, 'add', '.')
    await git(path, 'commit', '-qm', 'seed')
  }
  await git(repoPath, 'worktree', 'add', '-qb', 'feature', checkout)
  checkout = (await listWorktreesStrict(repoPath))[1]!.path
})

afterEach(async () => {
  vi.restoreAllMocks()
  await removeTree(scratch)
})

describe('a delete of a workspace holding a separate repository', () => {
  async function remove(options: { force?: boolean; allowUnverifiedPtyStop?: boolean }) {
    const repo = { id: 'owner', path: repoPath, displayName: 'repo', badgeColor: '', addedAt: 1 }
    const recordsDir = join(scratch, 'records')
    await mkdir(recordsDir, { recursive: true })
    await loadWorktreeRemovalRecords(recordsDir)
    const store = partialRuntimeStore({
      getProjects: () => [],
      getRepos: () => [repo],
      getRepo: (id) => (id === repo.id ? repo : undefined),
      removeWorktreeMeta: () => {},
      setWorktreeMeta: (_target, meta) => mergeWorktreeMetaForWrite(undefined, meta)
    })
    installForkWorktreeSnapshots({ getSettings: () => ({}) })
    const runtime = new OrcaRuntimeService(store)
    vi.spyOn(runtime.parts.queries, 'listTerminals').mockResolvedValue({
      terminals: [],
      totalCount: 0,
      truncated: false
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: teardown of a worktree with no sessions only lists the provider's processes.
    const provider = { listProcesses: async () => [] } as unknown as IPtyProvider
    vi.spyOn(runtime.parts.host, 'getLocalProvider').mockReturnValue(provider)
    const selector = `id:${repo.id}::${checkout}`
    const run = () =>
      runtime.parts.workspaces.removeManagedWorktree(selector, {
        ...options,
        waitForBackgroundRemoval: true
      })
    return { runtime, run }
  }

  it('refuses an agent force over a dirty clone, names it, and a person can go ahead', async () => {
    const nested = await clone('tools/clone')
    await writeFile(join(nested, 'edit.txt'), 'made-up work\n')
    const { runtime, run } = await remove(FORCE)
    // An agent that sends the person's flag itself.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an orchestration caller is read as an agent before any other field.
    const agent = { runtime, orchestrationCaller: { kind: 'made-up' } } as unknown as Parameters<
      typeof forkWithCallerNestedRepoWaiver
    >[0]
    await expect(forkWithCallerNestedRepoWaiver(agent, FORCE, run)).rejects.toThrow(
      /tools\/clone \(uncommitted changes\)/
    )
    await expect(
      forkWithPersonNestedRepoWaiver({ ...FORCE, forkDeleteNestedRepos: false }, run)
    ).rejects.toThrow(/tools\/clone/)
    expect(existsSync(join(nested, 'edit.txt'))).toBe(true)
    await forkWithPersonNestedRepoWaiver(FORCE, run)
    expect(existsSync(checkout)).toBe(false)
  })

  it('removes a workspace whose clone is clean and pushed', async () => {
    await clone('tools/clone')
    const { run } = await remove(FORCE)
    await run()
    expect(existsSync(checkout)).toBe(false)
  })

  it('refuses an unforced delete over a clone in an ignored folder, which git would delete', async () => {
    const nested = await clone('private/clone')
    await writeFile(join(nested, 'edit.txt'), 'made-up work\n')
    const { run } = await remove({})
    await expect(run()).rejects.toThrow(/private\/clone/)
    expect(existsSync(join(nested, 'edit.txt'))).toBe(true)
  })

  it('names the companion checkout that holds the clone', async () => {
    const nested = await clone('clone')
    await writeFile(join(nested, 'edit.txt'), 'made-up work\n')
    await expect(
      forkRefuseCompanionNestedRepoWork({ checkoutPath: checkout, displayName: 'web' })
    ).rejects.toThrow(/web: clone \(uncommitted changes\)/)
  })
})

describe('what counts as work in a nested repository', () => {
  it('counts a stash, another branch, a clone among dependencies and an unreadable one', async () => {
    const stashed = await clone('stashed')
    await writeFile(join(stashed, '.gitignore'), 'changed\n')
    await git(stashed, 'stash', '-q')
    const branched = await clone('branched')
    await git(branched, 'checkout', '-qb', 'side')
    await git(branched, 'commit', '-q', '--allow-empty', '-m', 'side work')
    await git(branched, 'checkout', '-q', 'main')
    const dependency = await clone('node_modules/patched')
    await writeFile(join(dependency, 'edit.txt'), 'x')
    await mkdir(join(checkout, 'broken', '.git', 'objects'), { recursive: true })
    expect(await work()).toEqual([
      { path: 'branched', work: ['commits or a stash on no remote'] },
      { path: 'broken', work: ['unreadable'] },
      { path: 'node_modules/patched', work: ['uncommitted changes'] },
      { path: 'stashed', work: ['commits or a stash on no remote'] }
    ])
  })

  it('counts none for a tag clone, an empty .git, a new empty repository or a worktree on a branch', async () => {
    await git(remote, 'checkout', '-q', '--detach')
    await git(remote, 'commit', '-q', '--allow-empty', '-m', 'release')
    await git(remote, 'tag', 'v1')
    await git(remote, 'checkout', '-q', 'main')
    await clone('private/release', '--depth', '1', '--branch', 'v1')
    await mkdir(join(checkout, 'private', 'marker', '.git'), { recursive: true })
    await git(checkout, 'init', '-q', 'private/empty')
    const elsewhere = join(scratch, 'elsewhere')
    await git(scratch, 'clone', '-q', remote, elsewhere)
    await git(elsewhere, 'worktree', 'add', '-qb', 'linked', join(checkout, 'private/linked'))
    await git(join(checkout, 'private/linked'), 'commit', '-q', '--allow-empty', '-m', 'kept there')
    expect(await work()).toEqual([])
  })

  it('counts an unpushed submodule commit unless a person already gave submodules up', async () => {
    await git(checkout, 'submodule', '--quiet', 'add', `file://${remote}`, 'sub')
    await git(checkout, 'commit', '-qm', 'add sub')
    expect(await work()).toEqual([])
    await git(join(checkout, 'sub'), 'commit', '-q', '--allow-empty', '-m', 'only here')
    expect(await work()).toEqual([{ path: 'sub', work: ['commits or a stash on no remote'] }])
    expect(await work(true)).toEqual([])
  })
})
