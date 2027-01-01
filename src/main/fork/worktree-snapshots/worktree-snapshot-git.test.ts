// Worktree snapshots over throwaway repos (the lost work sandbox): create, restore, prune.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  commitFile,
  createLostWorkRepo,
  createLostWorkSandbox,
  type LostWorkSandbox
} from '../lost-work/lost-work.test-fixture'
import { endSubprocessStdin } from '../../../shared/process-streams/subprocess-stdin-write'
import {
  createWorktreeSnapshot,
  listWorktreeSnapshots,
  pruneWorktreeSnapshots,
  restoreWorktreeSnapshot,
  snapshotWorkspaceName,
  type SnapshotGit
} from './worktree-snapshot-git'

let sandbox: LostWorkSandbox
let repoPath: string
let git: SnapshotGit

beforeEach(async () => {
  sandbox = await createLostWorkSandbox()
  repoPath = (await createLostWorkRepo(sandbox)).path
  git = (args, options) =>
    new Promise((resolve, reject) => {
      const child = spawn('git', args, {
        cwd: options.cwd,
        env: {
          PATH: process.env.PATH ?? '',
          HOME: sandbox.root,
          GIT_CONFIG_GLOBAL: sandbox.emptyConfig,
          GIT_CONFIG_NOSYSTEM: '1',
          ...options.env
        }
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk) => (stdout += String(chunk)))
      child.stderr.on('data', (chunk) => (stderr += String(chunk)))
      child.on('error', reject)
      child.on('close', (code) =>
        code === 0 ? resolve(stdout) : reject(new Error(`git ${args[0]}: ${stderr.trim()}`))
      )
      // BAD-1225: an early-exiting git's EPIPE on stdin is no failure (see the lost work fixture).
      endSubprocessStdin(child.stdin, options.stdin ?? '')
    })
})

afterEach(async () => {
  await sandbox.dispose()
})

const repo = () => ({ id: 'repo-1', name: 'project', path: repoPath })

async function addWorktree(branch: string): Promise<string> {
  const path = join(sandbox.root, `wt-${branch}`)
  await sandbox.run(repoPath, 'worktree', 'add', '-q', '-b', branch, path, 'main')
  return path
}

describe('createWorktreeSnapshot', () => {
  it('makes no snapshot for a clean, fully pushed worktree', async () => {
    const path = await addWorktree('clean')
    expect(await createWorktreeSnapshot(git, path, 1_000)).toBeNull()
    expect(await listWorktreeSnapshots(git, repo(), 14)).toEqual([])
  })

  it('snapshots an uncommitted edit and an untracked file, not an ignored one', async () => {
    const path = await addWorktree('dirty')
    await commitFile(sandbox, repoPath, '.gitignore', '.env\n', 'ignore')
    await sandbox.run(path, 'merge', '-q', 'main')
    await writeFile(join(path, 'README.md'), 'edited\n')
    await writeFile(join(path, 'new.txt'), 'untracked\n')
    await writeFile(join(path, '.env'), 'SECRET=1\n')
    const indexBefore = await sandbox.run(path, 'status', '--porcelain=v1')

    const created = await createWorktreeSnapshot(git, path, 5_000)

    expect(created?.ref).toBe('refs/orca/snapshots/wt-dirty/5000')
    expect(await sandbox.run(path, 'status', '--porcelain=v1')).toBe(indexBefore)
    const files = (await sandbox.run(repoPath, 'ls-tree', '-r', '--name-only', created!.commit))
      .split('\n')
      .sort()
    expect(files).toContain('new.txt')
    expect(files).not.toContain('.env')
    expect(await sandbox.run(repoPath, 'show', `${created!.commit}:README.md`)).toBe('edited')
    const [listed] = await listWorktreeSnapshots(git, repo(), 14)
    expect(listed).toMatchObject({
      id: 'wt-dirty/5000',
      branch: 'dirty',
      path,
      createdAt: 5_000,
      expiresAt: 5_000 + 14 * 86_400_000
    })
  })

  // BAD-2368: with a short expiry, a split private index took the shared half of the worktree's own away.
  it('leaves the own index of a worktree readable with core.splitIndex on', async () => {
    await sandbox.run(repoPath, 'config', 'core.splitIndex', 'true')
    await sandbox.run(repoPath, 'config', 'splitIndex.sharedIndexExpire', 'now')
    const path = await addWorktree('split')
    for (const now of [1_000, 2_000]) {
      await writeFile(join(path, 'notes.txt'), `draft ${now}\n`)
      const snapshot = await createWorktreeSnapshot(git, path, now)
      expect(await git(['show', `${snapshot!.commit}:notes.txt`], { cwd: path })).toBe(
        `draft ${now}\n`
      )
      expect(await git(['status', '--porcelain'], { cwd: path })).toBe('?? notes.txt\n')
    }
  })

  it('snapshots a clean worktree that has an unpushed commit', async () => {
    const path = await addWorktree('ahead')
    await commitFile(sandbox, path, 'a.txt', 'a\n', 'ahead')
    const created = await createWorktreeSnapshot(git, path, 2_000)
    expect(created).not.toBeNull()
  })
})

describe('restoreWorktreeSnapshot', () => {
  it('recreates the worktree with its branch, edit and untracked file', async () => {
    const path = await addWorktree('feature')
    await commitFile(sandbox, path, 'kept.txt', 'kept\n', 'work')
    const head = await sandbox.run(path, 'rev-parse', 'HEAD')
    await writeFile(join(path, 'README.md'), 'edited\n')
    await writeFile(join(path, 'new.txt'), 'untracked\n')
    const created = await createWorktreeSnapshot(git, path, 7_000)
    await sandbox.run(repoPath, 'worktree', 'remove', '--force', path)
    await sandbox.run(repoPath, 'branch', '-D', 'feature')

    const [snapshot] = await listWorktreeSnapshots(git, repo(), 14)
    const restored = await restoreWorktreeSnapshot(git, repoPath, snapshot, path)

    expect(restored).toMatchObject({ path, branch: 'feature', note: null })
    expect(await readFile(join(path, 'new.txt'), 'utf8')).toBe('untracked\n')
    expect(await readFile(join(path, 'README.md'), 'utf8')).toBe('edited\n')
    expect(await sandbox.run(path, 'rev-parse', 'HEAD')).toBe(head)
    expect(await sandbox.run(path, 'symbolic-ref', '--short', 'HEAD')).toBe('feature')
    expect(await sandbox.run(path, 'status', '--porcelain=v1')).toBe('M README.md\n?? new.txt')
    expect(created).not.toBeNull()
  })

  it('puts the worktree on a sibling branch when the name is taken at another commit', async () => {
    const path = await addWorktree('clash')
    await writeFile(join(path, 'new.txt'), 'x\n')
    await createWorktreeSnapshot(git, path, 8_000)
    await sandbox.run(repoPath, 'worktree', 'remove', '--force', path)
    await commitFile(sandbox, repoPath, 'other.txt', 'o\n', 'moves main')
    await sandbox.run(repoPath, 'branch', '-f', 'clash', 'main')

    const [snapshot] = await listWorktreeSnapshots(git, repo(), 14)
    const restored = await restoreWorktreeSnapshot(git, repoPath, snapshot, path)

    expect(restored.branch).toBe('clash-restored-8000')
    expect(restored.note).toContain('clash')
    expect(existsSync(join(path, 'new.txt'))).toBe(true)
  })
})

describe('pruneWorktreeSnapshots', () => {
  it('deletes only snapshots past the retention', async () => {
    const path = await addWorktree('old')
    await writeFile(join(path, 'a.txt'), 'a\n')
    await createWorktreeSnapshot(git, path, 1_000)
    await rm(join(path, 'a.txt'))
    await writeFile(join(path, 'b.txt'), 'b\n')
    const day = 86_400_000
    await createWorktreeSnapshot(git, path, 10 * day)

    const pruned = await pruneWorktreeSnapshots(git, repo(), 14, 16 * day)

    expect(pruned).toBe(1)
    expect((await listWorktreeSnapshots(git, repo(), 14)).map((s) => s.id)).toEqual([
      `wt-old/${10 * day}`
    ])
  })
})

describe('snapshotWorkspaceName', () => {
  it('keeps a ref-safe folder name', () => {
    expect(snapshotWorkspaceName('/w/my feature//')).toBe('my-feature')
    expect(snapshotWorkspaceName('/')).toBe('workspace')
  })
})

// BAD-1628: the snapshot's git add runs no clean or process filter the checkout's own config names;
// a filter set up outside the checkout (git-lfs installs into the global config) still runs.
describe('createWorktreeSnapshot and filters', () => {
  /** A filter program that leaves a marker file and upper-cases what it stores. */
  async function markingFilter(name: string): Promise<{ command: string; marker: string }> {
    const marker = join(sandbox.root, `${name}.ran`)
    const script = join(sandbox.root, `${name}.sh`)
    await writeFile(script, `#!/bin/sh\ntouch '${marker}'\ntr a-z A-Z\n`)
    return { command: `sh '${script}'`, marker }
  }

  it("does not run a clean or process filter the checkout's config names", async () => {
    const path = await addWorktree('filtered')
    const clean = await markingFilter('worker-clean')
    const proc = await markingFilter('worker-process')
    await sandbox.run(path, 'config', 'filter.m.clean', clean.command)
    await sandbox.run(path, 'config', 'filter.p.process', proc.command)
    await sandbox.run(path, 'config', 'filter.p.required', 'true')
    await writeFile(join(path, '.gitattributes'), 'new.txt filter=m\nother.txt filter=p\n')
    await writeFile(join(path, 'new.txt'), 'kept as written\n')
    await writeFile(join(path, 'other.txt'), 'also as written\n')

    const created = await createWorktreeSnapshot(git, path, 7_000)

    expect(created).not.toBeNull()
    expect(existsSync(clean.marker)).toBe(false)
    expect(existsSync(proc.marker)).toBe(false)
    expect(await sandbox.run(repoPath, 'show', `${created!.commit}:new.txt`)).toBe(
      'kept as written'
    )
    expect(await sandbox.run(repoPath, 'show', `${created!.commit}:other.txt`)).toBe(
      'also as written'
    )
  })

  it('still runs a filter set up outside the checkout, even when the checkout renames its program', async () => {
    const path = await addWorktree('lfs-like')
    const global = await markingFilter('global-clean')
    const worker = await markingFilter('worker-override')
    await writeFile(sandbox.emptyConfig, `[filter "big"]\n\tclean = ${global.command}\n`)
    await sandbox.run(path, 'config', 'filter.big.clean', worker.command)
    await writeFile(join(path, '.gitattributes'), 'big.bin filter=big\n')
    await writeFile(join(path, 'big.bin'), 'large content\n')

    const created = await createWorktreeSnapshot(git, path, 8_000)

    expect(existsSync(worker.marker)).toBe(false)
    expect(existsSync(global.marker)).toBe(true)
    expect(await sandbox.run(repoPath, 'show', `${created!.commit}:big.bin`)).toBe('LARGE CONTENT')
  })
})

// BAD-1684: the restore's checkout of a snapshot (git worktree add) runs no smudge program the
// repository's config names for a path the snapshot's .gitattributes marks; a global one still runs.
describe('restoreWorktreeSnapshot and smudge filters', () => {
  async function markingSmudge(name: string): Promise<{ command: string; marker: string }> {
    const marker = join(sandbox.root, `${name}.ran`)
    const script = join(sandbox.root, `${name}.sh`)
    await writeFile(script, `#!/bin/sh\ntouch '${marker}'\ntr a-z A-Z\n`)
    return { command: `sh '${script}'`, marker }
  }

  async function snapshotAndRemove(branch: string, now: number): Promise<string> {
    const path = await addWorktree(branch)
    await writeFile(join(path, '.gitattributes'), '*.txt filter=m\n')
    await writeFile(join(path, 'new.txt'), 'kept as written\n')
    expect(await createWorktreeSnapshot(git, path, now)).not.toBeNull()
    await sandbox.run(repoPath, 'worktree', 'remove', '--force', path)
    await sandbox.run(repoPath, 'branch', '-D', branch)
    return path
  }

  it("does not run a smudge filter the repository's config names", async () => {
    const path = await snapshotAndRemove('smudged', 9_000)
    // What the worker wrote into the repository's shared config, which outlives its workspace.
    const worker = await markingSmudge('worker-smudge')
    await sandbox.run(repoPath, 'config', 'filter.m.smudge', worker.command)
    await sandbox.run(repoPath, 'config', 'filter.m.required', 'true')
    const [snapshot] = await listWorktreeSnapshots(git, repo(), 14)

    await restoreWorktreeSnapshot(git, repoPath, snapshot, path)

    expect(existsSync(worker.marker)).toBe(false)
    expect(await readFile(join(path, 'new.txt'), 'utf8')).toBe('kept as written\n')
  })

  it('still runs a smudge filter set up outside the checkout', async () => {
    const path = await snapshotAndRemove('global-smudge', 10_000)
    const global = await markingSmudge('global-smudge')
    const worker = await markingSmudge('worker-smudge')
    await writeFile(sandbox.emptyConfig, `[filter "m"]\n\tsmudge = ${global.command}\n`)
    await sandbox.run(repoPath, 'config', 'filter.m.smudge', worker.command)
    const [snapshot] = await listWorktreeSnapshots(git, repo(), 14)

    await restoreWorktreeSnapshot(git, repoPath, snapshot, path)

    expect(existsSync(worker.marker)).toBe(false)
    expect(existsSync(global.marker)).toBe(true)
    expect(await readFile(join(path, 'new.txt'), 'utf8')).toBe('KEPT AS WRITTEN\n')
  })
})
