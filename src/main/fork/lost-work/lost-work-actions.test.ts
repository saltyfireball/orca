// SLRM-2096: lost work actions over throwaway repos. Each test makes its own repo in a temp folder.
import { mkdir, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LostWorkAction, LostWorkItem } from '../../../shared/fork/lost-work'
import {
  createWorktreeSnapshot,
  listWorktreeSnapshots,
  restoreWorktreeSnapshot
} from '../worktree-snapshots/worktree-snapshot-git'
import { FORK_HOST_MOUNT_IO } from '../worktree-mount-stop/worktree-mount-stop'
import { runLostWorkAction } from './lost-work-actions'
import { isSquashMerged, readBasePatchIds } from './lost-work-git'
import { pullRequestCompareUrl, remoteWebUrl } from './lost-work-links'
import type { LostWorkRepo } from './lost-work-scan'
import {
  addWorktreeOnMissingDrive,
  commitFile,
  createLostWorkRepo,
  createLostWorkSandbox,
  lostWorkTestDeps,
  snapshotGitOf,
  type LostWorkSandbox
} from './lost-work.test-fixture'

// Only Date is fixed, so the wall clock cannot change a result; timers stay real.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.UTC(2026, 0, 15, 12))
})
afterEach(() => {
  vi.useRealTimers()
})

let sandbox: LostWorkSandbox
let repo: LostWorkRepo
let tracked: Set<string>

beforeEach(async () => {
  sandbox = await createLostWorkSandbox()
  repo = await createLostWorkRepo(sandbox)
  tracked = new Set()
})

afterEach(async () => {
  await sandbox.dispose()
})

function deps() {
  return {
    ...lostWorkTestDeps(sandbox, tracked),
    findRepo: (id: string) => (id === repo.id ? repo : null)
  }
}

function item(over: Partial<LostWorkItem>): LostWorkItem {
  return {
    id: 'x',
    kind: 'branch',
    risk: 'would-lose-work',
    reasons: [],
    repoId: repo.id,
    repoName: repo.name,
    baseRef: 'origin/main',
    unmergedCommits: null,
    unpushedCommits: null,
    dirtyFiles: null,
    lastCommitAt: null,
    ...over
  }
}

function act(action: LostWorkAction, target: LostWorkItem, extra = {}) {
  return runLostWorkAction(deps(), { action, item: target, ...extra })
}

async function branchWithCommit(branch: string): Promise<string> {
  await sandbox.run(repo.path, 'checkout', '-q', '-b', branch)
  const head = await commitFile(sandbox, repo.path, `${branch}.txt`, 'work\n', branch)
  await sandbox.run(repo.path, 'checkout', '-q', 'main')
  return head
}

// Each case runs real git commands in a temp repo (bundle, format-patch, worktree add), which
// takes several seconds on a loaded CI runner.
describe('runLostWorkAction', { timeout: 30_000 }, () => {
  it('saves a branch as a bundle and a patch in the chosen folder', async () => {
    const head = await branchWithCommit('topic')
    const folder = join(sandbox.root, 'archive')
    await mkdir(folder)
    const target = item({ branch: 'topic', head })
    const bundle = await act('save-bundle', target, { folder })
    const patch = await act('save-patch', target, { folder })
    expect(bundle.ok && patch.ok).toBe(true)
    const files = (await readdir(folder)).sort()
    expect(files).toHaveLength(2)
    expect(files.some((file) => file.endsWith('.bundle'))).toBe(true)
    expect(files.some((file) => file.endsWith('.patch'))).toBe(true)
    await sandbox.run(
      repo.path,
      'bundle',
      'verify',
      join(
        folder,
        files.find((f) => f.endsWith('.bundle'))!
      )
    )
  })

  it('runs no diff or textconv program the repository names (BAD-2161)', async () => {
    const marker = join(sandbox.root, 'marker')
    const program = join(sandbox.root, 'program.sh')
    await writeFile(program, `#!/bin/sh\necho ran >> "${marker}"\ncat "$1"\n`, { mode: 0o755 })
    await sandbox.run(repo.path, 'config', 'diff.x.textconv', program)
    await sandbox.run(repo.path, 'config', 'diff.external', program)
    await writeFile(join(repo.path, '.git', 'info', 'attributes'), '*.md diff=x\n')
    const folder = join(sandbox.root, 'archive')
    await mkdir(folder)
    const tree = join(sandbox.root, 'wt-dirty')
    await sandbox.run(repo.path, 'worktree', 'add', '-q', '-b', 'dirty', tree)
    const head = await commitFile(sandbox, tree, 'NEW.md', 'work\n', 'work')
    await writeFile(join(tree, 'README.md'), 'edited\n')
    const target = item({ kind: 'worktree', branch: 'dirty', head, path: tree })
    expect((await act('save-patch', target, { folder })).ok).toBe(true)
    await writeFile(join(repo.path, 'README.md'), 'stashed\n')
    await sandbox.run(repo.path, 'stash', 'push', '-q', '-m', 'keep')
    const stash = await sandbox.run(repo.path, 'rev-parse', 'stash@{0}')
    const stashed = item({ kind: 'stash', head: stash, branch: null })
    expect((await act('save-patch', stashed, { folder })).ok).toBe(true)
    await isSquashMerged(sandbox.git, repo.path, 'main', 'dirty', () =>
      readBasePatchIds(sandbox.git, repo.path, 'dirty', 5)
    )
    expect(await readdir(folder)).toHaveLength(3)
    expect(existsSync(marker)).toBe(false)
  })

  it('refuses to save without an existing absolute folder', async () => {
    const head = await branchWithCommit('topic')
    const target = item({ branch: 'topic', head })
    expect(await act('save-patch', target, {})).toMatchObject({ ok: false })
    expect(await act('save-patch', target, { folder: 'relative' })).toMatchObject({ ok: false })
    expect(
      await act('save-patch', target, { folder: join(sandbox.root, 'missing') })
    ).toMatchObject({ ok: false, error: 'The archive folder does not exist.' })
  })

  it('deletes a branch with commits nowhere else only after the loss is confirmed', async () => {
    const head = await branchWithCommit('topic')
    const target = item({ branch: 'topic', head })
    expect((await act('delete-branch', target)).ok).toBe(false)
    expect(await sandbox.run(repo.path, 'branch', '--list', 'topic')).toContain('topic')
    expect(await act('delete-branch', target, { confirmedLoss: true })).toEqual({ ok: true })
    expect(await sandbox.run(repo.path, 'branch', '--list', 'topic')).toBe('')
  })

  it('deletes a pushed branch without the second confirm', async () => {
    const head = await branchWithCommit('shared')
    await sandbox.run(repo.path, 'push', '-q', 'origin', 'shared')
    expect(await act('delete-branch', item({ branch: 'shared', head }))).toEqual({ ok: true })
  })

  it('refuses a branch that moved since the scan', async () => {
    await branchWithCommit('topic')
    const result = await act('delete-branch', item({ branch: 'topic', head: 'a'.repeat(40) }), {
      confirmedLoss: true
    })
    expect(result).toMatchObject({ ok: false })
    expect(result.ok ? '' : result.error).toContain('moved')
  })

  it('drops a stash only with the loss confirmed', async () => {
    await writeFile(join(repo.path, 'README.md'), 'changed\n')
    await sandbox.run(repo.path, 'stash', 'push', '-q', '-m', 'keep')
    const head = await sandbox.run(repo.path, 'rev-parse', 'stash@{0}')
    const target = item({ kind: 'stash', head, branch: null })
    expect((await act('drop-stash', target)).ok).toBe(false)
    expect(await act('drop-stash', target, { confirmedLoss: true })).toEqual({ ok: true })
    expect(await sandbox.run(repo.path, 'stash', 'list')).toBe('')
  })

  it('prunes only a worktree whose folder is gone', async () => {
    const path = join(sandbox.root, 'wt-gone')
    await sandbox.run(repo.path, 'worktree', 'add', '-q', '-b', 'gone', path, 'main')
    const target = item({ kind: 'missing-folder', path, branch: 'gone' })
    expect(await act('prune-worktree', target)).toMatchObject({ ok: false })
    await rm(path, { recursive: true, force: true })
    expect(await act('prune-worktree', target)).toEqual({ ok: true })
    expect(await sandbox.run(repo.path, 'worktree', 'list')).not.toContain('wt-gone')
    expect(await sandbox.run(repo.path, 'branch', '--list', 'gone')).toContain('gone')
  })

  it('forgets only the chosen worktree when others are missing too (BAD-2101)', async () => {
    const paths: Record<string, string> = {}
    for (const name of ['chosen', 'other', 'locked', 'present']) {
      paths[name] = join(sandbox.root, `wt-${name}`)
      await sandbox.run(repo.path, 'worktree', 'add', '-q', '-b', name, paths[name], 'main')
    }
    // Staged work lives in the record prune would drop.
    await writeFile(join(paths.other, 'staged.txt'), 'staged\n')
    await sandbox.run(paths.other, 'add', 'staged.txt')
    await sandbox.run(repo.path, 'worktree', 'lock', '--reason', 'usb disk', paths.locked)
    const away = join(sandbox.root, 'unplugged')
    await rename(paths.other, away)
    await rm(paths.chosen, { recursive: true, force: true })
    await rm(paths.locked, { recursive: true, force: true })
    const forget = (name: string) =>
      act('prune-worktree', item({ kind: 'missing-folder', path: paths[name], branch: name }))
    const listed = async () =>
      (await sandbox.run(repo.path, 'worktree', 'list', '--porcelain'))
        .split('\n')
        .filter((line) => line.startsWith('branch '))
        .map((line) => line.replace('branch refs/heads/', ''))

    expect(await forget('present')).toMatchObject({ ok: false })
    expect(await forget('locked')).toMatchObject({
      ok: false,
      error: expect.stringContaining('locked')
    })
    expect(await listed()).toEqual(['main', 'chosen', 'locked', 'other', 'present'])
    expect(await forget('chosen')).toEqual({ ok: true })
    expect(await listed()).toEqual(['main', 'locked', 'other', 'present'])
    expect(await sandbox.run(repo.path, 'branch', '--list', 'chosen')).toContain('chosen')

    // The drive returns: the checkout still knows its branch and what was staged.
    await rename(away, paths.other)
    expect(await sandbox.run(paths.other, 'status', '--porcelain', '--branch')).toBe(
      '## other\nA  staged.txt'
    )
  })

  describe('forgetting a missing detached worktree (BAD-2101)', () => {
    let path: string
    let head: string

    beforeEach(async () => {
      path = join(sandbox.root, 'wt-detached')
      await sandbox.run(repo.path, 'worktree', 'add', '-q', '--detach', path, 'main')
      head = await commitFile(sandbox, path, 'only-here.txt', 'work\n', 'on no branch')
    })

    const forget = async () => {
      await rm(path, { recursive: true, force: true })
      return act('prune-worktree', item({ kind: 'missing-folder', path, branch: null, head }))
    }
    const collect = async () => {
      await sandbox.run(repo.path, 'reflog', 'expire', '--expire=now', '--all')
      await sandbox.run(repo.path, 'gc', '--quiet', '--prune=now')
    }
    const branches = async () =>
      (await sandbox.run(repo.path, 'branch', '--format=%(refname:short)')).split('\n')

    it('keeps commits that are on no branch', async () => {
      expect(await forget()).toEqual({ ok: true })
      await collect()
      expect(await sandbox.run(repo.path, 'show', `${head}:only-here.txt`)).toBe('work')
      expect(await sandbox.run(repo.path, 'branch', '--contains', head)).toContain('detached-')
      expect(await sandbox.run(repo.path, 'worktree', 'list')).not.toContain(path)
    })

    it('keeps them when only a snapshot, which expires, holds them', async () => {
      await sandbox.run(repo.path, 'update-ref', 'refs/orca/snapshots/1/x', head)
      expect(await forget()).toEqual({ ok: true })
      await sandbox.run(repo.path, 'update-ref', '-d', 'refs/orca/snapshots/1/x')
      await collect()
      expect(await sandbox.run(repo.path, 'show', `${head}:only-here.txt`)).toBe('work')
    })

    it('keeps them when only a stash, which gets dropped, holds them (BAD-2110)', async () => {
      await writeFile(join(path, 'only-here.txt'), 'edited\n')
      await sandbox.run(path, 'stash', 'push', '-q')
      expect(await forget()).toEqual({ ok: true })
      await sandbox.run(repo.path, 'stash', 'drop', '-q')
      await collect()
      expect(await sandbox.run(repo.path, 'show', `${head}:only-here.txt`)).toBe('work')
    })

    it.each([
      ['branch', 'refs/heads/kept'],
      ['tag', 'refs/tags/kept'],
      ['remote branch', 'refs/remotes/origin/kept']
    ])('makes no branch when a %s holds them', async (_name, ref) => {
      await sandbox.run(repo.path, 'update-ref', ref, head)
      const before = await branches()
      expect(await forget()).toEqual({ ok: true })
      expect(await branches()).toEqual(before)
      expect(await sandbox.run(repo.path, 'worktree', 'list')).not.toContain(path)
    })

    it('refuses and keeps the record when the commits cannot be saved', async () => {
      // Another git holding the new branch's lock makes update-ref fail.
      const lock = join(
        repo.path,
        '.git',
        'refs',
        'heads',
        `detached-wt-detached-${head.slice(0, 7)}.lock`
      )
      await writeFile(lock, '')
      expect(await forget()).toMatchObject({ ok: false, error: expect.stringContaining(head) })
      expect(await sandbox.run(repo.path, 'worktree', 'list')).toContain(path)
      await rm(lock)
      expect(await forget()).toEqual({ ok: true })
      expect(await sandbox.run(repo.path, 'branch', '--contains', head)).toContain('detached-')
    })
  })

  it('asks again before forgetting a worktree whose drive is not mounted (BAD-2101)', async () => {
    const path = await addWorktreeOnMissingDrive(sandbox, repo.path, 'away')
    const forget = (hostMounts: () => Promise<string[]>, extra = {}) =>
      runLostWorkAction(
        {
          ...deps(),
          mountIo: {
            ...FORK_HOST_MOUNT_IO,
            platform: 'linux',
            hostMounts,
            fstab: async () => ''
          }
        },
        {
          action: 'prune-worktree',
          item: item({ kind: 'missing-folder', path, branch: 'away' }),
          ...extra
        }
      )
    const list = () => sandbox.run(repo.path, 'worktree', 'list')
    expect(await forget(async () => ['/'])).toMatchObject({
      ok: false,
      error: expect.stringContaining('Nothing is mounted at /mnt/orca-test-unplugged')
    })
    expect(await forget(() => Promise.reject(new Error('no table')))).toMatchObject({
      ok: false,
      error: expect.stringContaining('could not tell whether a drive is mounted')
    })
    expect(await list()).toContain(path)
    expect(await forget(async () => ['/'], { confirmedMissingDrive: true })).toEqual({ ok: true })
    expect(await list()).not.toContain(path)
  })

  it('removes an untracked worktree, asking first when it has changes', async () => {
    const path = join(sandbox.root, 'wt-orphan')
    await sandbox.run(repo.path, 'worktree', 'add', '-q', '-b', 'orphan', path, 'main')
    await writeFile(join(path, 'README.md'), 'dirty\n')
    const target = item({ kind: 'untracked-worktree', path, branch: 'orphan' })
    expect((await act('remove-untracked-worktree', target)).ok).toBe(false)
    tracked.add(`${repo.id}::${path}`)
    expect((await act('remove-untracked-worktree', target, { confirmedLoss: true })).ok).toBe(false)
    tracked.clear()
    expect(await act('remove-untracked-worktree', target, { confirmedLoss: true })).toEqual({
      ok: true
    })
    expect(existsSync(path)).toBe(false)
  })

  it('leaves a restorable snapshot before it removes a dirty untracked worktree (BAD-767)', async () => {
    const path = join(sandbox.root, 'wt-snap')
    await sandbox.run(repo.path, 'worktree', 'add', '-q', '-b', 'snap', path, 'main')
    await writeFile(join(path, 'README.md'), 'edited\n')
    await writeFile(join(path, 'new-file.txt'), 'brand new\n')
    await writeFile(join(path, '.gitignore'), 'secret.env\n')
    await writeFile(join(path, 'secret.env'), 'KEY=1\n')
    const git = snapshotGitOf(sandbox)
    const target = item({ kind: 'untracked-worktree', path, branch: 'snap' })
    const result = await runLostWorkAction(
      {
        ...deps(),
        snapshotBeforeRemoval: async (_repoPath, worktreePath) => {
          await createWorktreeSnapshot(git, worktreePath, Date.now())
        }
      },
      { action: 'remove-untracked-worktree', item: target, confirmedLoss: true }
    )
    expect(result).toEqual({ ok: true })
    expect(existsSync(path)).toBe(false)
    const snapshots = await listWorktreeSnapshots(
      git,
      { id: repo.id, name: repo.name, path: repo.path },
      14
    )
    expect(snapshots).toHaveLength(1)
    const target2 = join(sandbox.root, 'restored')
    await restoreWorktreeSnapshot(git, repo.path, snapshots[0], target2)
    expect(await readFile(join(target2, 'new-file.txt'), 'utf8')).toBe('brand new\n')
    expect(await readFile(join(target2, 'README.md'), 'utf8')).toBe('edited\n')
    // Ignored files stay out of a snapshot.
    expect(existsSync(join(target2, 'secret.env'))).toBe(false)
  })

  it('removes nothing when its snapshot cannot be written (BAD-767)', async () => {
    const path = join(sandbox.root, 'wt-nosnap')
    await sandbox.run(repo.path, 'worktree', 'add', '-q', '-b', 'nosnap', path, 'main')
    await writeFile(join(path, 'README.md'), 'edited\n')
    const result = await runLostWorkAction(
      {
        ...deps(),
        snapshotBeforeRemoval: async () => {
          throw new Error('no space left')
        }
      },
      {
        action: 'remove-untracked-worktree',
        item: item({ kind: 'untracked-worktree', path, branch: 'nosnap' }),
        confirmedLoss: true
      }
    )
    expect(result).toMatchObject({ ok: false })
    expect(existsSync(path)).toBe(true)
  })

  it('keeps an untracked worktree with a mount inside, and removes it once unmounted (BAD-2077)', async () => {
    const path = await realpath(sandbox.root).then((root) => join(root, 'wt-mount'))
    await sandbox.run(repo.path, 'worktree', 'add', '-q', '-b', 'mount', path, 'main')
    const mounted = join(path, 'data')
    await mkdir(mounted)
    await writeFile(join(mounted, 'precious.txt'), 'lives on another disk\n')
    let mounts = ['/', mounted]
    const remove = () =>
      runLostWorkAction(
        {
          ...deps(),
          mountIo: {
            platform: 'linux',
            realpath: (target) => realpath(target),
            hostMounts: async () => mounts,
            wslRealpath: async (_distro, target) => target,
            wslMounts: async () => []
          }
        },
        {
          action: 'remove-untracked-worktree',
          item: item({ kind: 'untracked-worktree', path, branch: 'mount' }),
          confirmedLoss: true
        }
      )
    expect(await remove()).toMatchObject({ ok: false, error: expect.stringContaining(mounted) })
    expect(existsSync(join(mounted, 'precious.txt'))).toBe(true)
    mounts = ['/']
    expect(await remove()).toEqual({ ok: true })
    expect(existsSync(path)).toBe(false)
  })

  it('refuses projects it does not know', async () => {
    expect(await act('push', item({ repoId: 'other', branch: 'x' }))).toMatchObject({ ok: false })
  })
})

describe('remote links', () => {
  it('turns ssh, scp and https remotes into web links', () => {
    expect(remoteWebUrl('git@github.com:owner/repo.git')).toBe('https://github.com/owner/repo')
    expect(remoteWebUrl('ssh://git@github.com/owner/repo')).toBe('https://github.com/owner/repo')
    expect(remoteWebUrl('https://github.com/owner/repo.git')).toBe('https://github.com/owner/repo')
    expect(remoteWebUrl('/local/path.git')).toBeNull()
    expect(remoteWebUrl('file:///x/y')).toBeNull()
  })

  it('builds a compare link for GitHub only', () => {
    expect(pullRequestCompareUrl('https://github.com/o/r', 'main', 'feat/x')).toBe(
      'https://github.com/o/r/compare/main...feat/x?expand=1'
    )
    expect(pullRequestCompareUrl('https://gitlab.example.test/o/r', 'main', 'x')).toBeNull()
  })
})
