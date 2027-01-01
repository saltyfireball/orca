// BAD-2328: on Windows a workspace's side checkouts are removed without following a junction. Git for
// Windows 2.53 may empty the folder behind one. On Windows this is real git and a real junction. Anywhere
// else a symlink stands in for it, the platform check answers Windows, and a `git` first on PATH empties
// every linked folder of a checkout before it removes it, as that git does.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import type { LostWorkItem } from '#shared/fork/lost-work'
import type * as WindowsRemoval from '../../git/worktrees/removal/windows-worktree-removal'
import { removeCompanionCheckout } from '../../runtime/workspaces/task-folder/companion-checkout-removal'
import { materializePlainFolderTaskFolder } from '../../runtime/workspaces/task-folder/plain-folder-task-folder'
import { rollbackTaskFolderItems } from '../../runtime/workspaces/task-folder/task-folder-git'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { runLostWorkAction } from '../lost-work/lost-work-actions'
import { lostWorkTestDeps, type LostWorkSandbox } from '../lost-work/lost-work.test-fixture'
import { removeRegisteredNestedWorktrees } from '../worker-archive/worker-archive-nested'
import {
  createWorktreeSnapshot,
  listWorktreeSnapshots,
  restoreWorktreeSnapshot,
  type SnapshotGit
} from '../worktree-snapshots/worktree-snapshot-git'

const onWindows = process.platform === 'win32'
const native = vi.hoisted(() => ({ answer: true }))
vi.mock('../../git/worktrees/removal/windows-worktree-removal', async (original) => {
  const real = await original<typeof WindowsRemoval>()
  return {
    ...real,
    usesNativeWindowsRemoval: (...args: Parameters<typeof real.usesNativeWindowsRemoval>) =>
      process.platform === 'win32' ? real.usesNativeWindowsRemoval(...args) : native.answer
  }
})
installRealWorkerThreadChildProcesses()

let root: string
let repo: string
let checkout: string
let outside: string

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
const runGit: SnapshotGit = async (args, { cwd, env, stdin }) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    input: stdin ?? '',
    env: { ...process.env, ...env }
  })

const linkOutside = (at = checkout) => symlink(outside, join(at, 'node_modules'), 'junction')

async function followingGit(): Promise<void> {
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  const bin = join(root, 'bin')
  await mkdir(bin)
  await writeFile(
    join(bin, 'git'),
    `#!/bin/sh
case " $* " in *" worktree remove "*)
  for last; do :; done
  find "$last" -type l -exec sh -c 'for link; do find "$link/" -type f -delete; done' _ {} +
esac
exec "${real}" "$@"
`
  )
  await chmod(join(bin, 'git'), 0o755)
  vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH}`)
}

beforeEach(async () => {
  native.answer = true
  // Git records the long form of a short Windows temp path such as RUNNER~1.
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-side-removal-')))
  await writeFile(join(root, 'gitconfig'), '[user]\n\tname = T\n\temail = t@example.test\n')
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'gitconfig'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  if (!onWindows) {
    await followingGit()
  }
  repo = join(root, 'repo')
  checkout = join(root, 'checkout')
  outside = join(root, 'outside')
  await mkdir(join(repo, 'packages'), { recursive: true })
  await mkdir(join(outside, 'lib'), { recursive: true })
  await writeFile(join(outside, 'lib', 'kept.js'), 'kept\n')
  git(repo, 'init', '-q', '-b', 'main')
  await writeFile(join(repo, '.gitignore'), 'node_modules\nnested\n')
  await writeFile(join(repo, 'packages', 'a.txt'), 'one\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-qm', 'base')
  git(repo, 'worktree', 'add', '-q', '-b', 'side', checkout)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await removeTree(root)
})

async function expectOnlyCheckoutGone(path = checkout): Promise<void> {
  expect(await readFile(join(outside, 'lib', 'kept.js'), 'utf8')).toBe('kept\n')
  expect(existsSync(path)).toBe(false)
  expect(git(repo, 'worktree', 'list', '--porcelain').match(/^worktree /gmu)).toHaveLength(
    path === checkout ? 1 : 2
  )
}

it.each([true, false])('a companion checkout, forced: %s', async (force) => {
  await linkOutside()
  if (force) {
    await writeFile(join(checkout, 'draft.txt'), 'draft\n')
  }
  // A member may name a folder inside its repository.
  const member = { sourcePath: join(repo, 'packages'), checkoutPath: checkout }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the removal reads these two fields only.
  await removeCompanionCheckout(member as never, 'side', { force })
  await expectOnlyCheckoutGone()
})

it('keeps a companion checkout with new files when not forced', async () => {
  await linkOutside()
  await writeFile(join(checkout, 'draft.txt'), 'draft\n')
  const member = { sourcePath: repo, checkoutPath: checkout }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
  await expect(removeCompanionCheckout(member as never, 'side', {})).rejects.toThrow()
  expect(await readFile(join(checkout, 'draft.txt'), 'utf8')).toBe('draft\n')
  expect(existsSync(join(outside, 'lib', 'kept.js'))).toBe(true)
})

it('a checkout of a multi-repo create that failed', async () => {
  await linkOutside()
  await rollbackTaskFolderItems([{ kind: 'git', sourcePath: repo, checkoutPath: checkout }])
  await expectOnlyCheckoutGone()
})

/** A task over two repositories in a plain folder: the first checkout links its packages, the second fails. */
async function failSecondPlainFolderCheckout(): Promise<string> {
  const hooks = join(root, 'hooks')
  const link = join(hooks, 'link.cjs')
  const shellPath = (path: string) => path.replaceAll('\\', '/')
  await mkdir(hooks)
  await writeFile(
    link,
    `require('node:fs').symlinkSync(${JSON.stringify(outside)}, 'node_modules', 'junction')\n`
  )
  await writeFile(
    join(hooks, 'post-checkout'),
    `#!/bin/sh\n"${shellPath(process.execPath)}" "${shellPath(link)}"\n`
  )
  await chmod(join(hooks, 'post-checkout'), 0o755)
  git(repo, 'config', 'core.hooksPath', hooks)
  const taskRootPath = join(root, 'task')
  const member = (name: string, sourcePath: string) => ({
    memberId: name,
    displayName: name,
    kind: 'git' as const,
    sourcePath,
    segment: name
  })
  const created = materializePlainFolderTaskFolder({
    plan: {
      projectId: 'p',
      anchor: { ...member('all', root), kind: 'folder' },
      companions: [member('first', repo), member('second', join(root, 'not-a-repository'))]
    },
    taskRootPath,
    branchName: 'task'
  })
  await expect(created).rejects.toThrow()
  return taskRootPath
}

it('a checkout of a task in a plain folder whose second repository failed', async () => {
  const taskRootPath = await failSecondPlainFolderCheckout()
  expect(await readFile(join(outside, 'lib', 'kept.js'), 'utf8')).toBe('kept\n')
  expect(existsSync(taskRootPath)).toBe(false)
  expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain('refs/heads/task')
  expect(git(repo, 'branch', '--list', 'task')).toBe('')
})

it('a Lost work delete', async () => {
  await linkOutside()
  const lostRepo = { id: 'r', name: 'repo', path: repo }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the deps read these two members only.
  const sandbox = { root, git: runGit } as unknown as LostWorkSandbox
  const deps = {
    ...lostWorkTestDeps(sandbox, new Set<string>()),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the delete reads these fields only.
    findRepo: () => lostRepo as never
  }
  // As the scan does: Git lists a Windows path with `/`.
  const listed = (await deps.listWorktrees(lostRepo)).find((row) => !row.isMainWorktree)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
  const item = {
    kind: 'untracked-worktree',
    repoId: 'r',
    path: listed?.path,
    branch: 'side'
  } as LostWorkItem
  const answer = await runLostWorkAction(deps, { action: 'remove-untracked-worktree', item })
  expect(answer).toEqual({ ok: true })
  await expectOnlyCheckoutGone()
})

it("a finished worker's nested worktree", async () => {
  const nested = join(checkout, 'nested')
  git(checkout, 'worktree', 'add', '-q', '--detach', nested)
  await linkOutside(nested)
  expect(await removeRegisteredNestedWorktrees(runGit, checkout, [nested])).toEqual([])
  await expectOnlyCheckoutGone(nested)
})

it('the checkout of a snapshot restore that failed', async () => {
  await writeFile(join(checkout, 'draft.txt'), 'draft\n')
  await createWorktreeSnapshot(runGit, checkout, 1_000)
  git(repo, 'worktree', 'remove', '--force', checkout)
  const [snapshot] = await listWorktreeSnapshots(runGit, { id: 'r', name: 'r', path: repo }, 14)
  // What a post-checkout hook may have linked before the restore failed.
  const failingReset: SnapshotGit = async (args, options) => {
    if (args.includes('reset')) {
      await linkOutside()
      throw new Error('reset failed')
    }
    return runGit(args, options)
  }
  await expect(restoreWorktreeSnapshot(failingReset, repo, snapshot, checkout)).rejects.toThrow(
    'reset failed'
  )
  await expectOnlyCheckoutGone()
})

it.skipIf(onWindows)('leaves the removal to git on macOS and Linux', async () => {
  native.answer = false
  await linkOutside()
  await rollbackTaskFolderItems([{ kind: 'git', sourcePath: repo, checkoutPath: checkout }])
  // The stand-in git ran, so the folder behind the link is empty.
  expect(existsSync(checkout)).toBe(false)
  expect(existsSync(join(outside, 'lib', 'kept.js'))).toBe(false)
})

it.skipIf(onWindows)('leaves a plain folder task to git on macOS and Linux', async () => {
  native.answer = false
  expect(existsSync(await failSecondPlainFolderCheckout())).toBe(false)
  expect(existsSync(join(outside, 'lib', 'kept.js'))).toBe(false)
})
