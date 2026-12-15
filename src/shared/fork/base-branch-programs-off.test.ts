// BAD-1820 (FORK.md): the base branch Sync, its Undo and the checked-out fast-forward run no hook the
// checkout's own config names (Git 2.54 hook.NAME.*), which core.hooksPath=/dev/null does not reach,
// and the fast-forward runs no smudge filter or fsmonitor program from that config either. Real git,
// skipped before 2.54 (older git has no config hooks and behaves as before).
import { execFile, execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '../testing/remove-temp-dirs.test-support'
import { parseWorktreeList } from '../git/worktrees/git-worktree-porcelain-parser'
import {
  fastForwardCheckedOutLocalBaseBranch,
  type LocalBaseBranchGit
} from '../worktree/base-refs/local-base-branch-fast-forward'
import {
  syncLocalBaseBranchToRemote,
  undoLocalBaseBranchSync
} from '../worktree/base-refs/local-base-branch-sync'

const [major = 0, minor = 0] = (
  /(\d+)\.(\d+)/u.exec(execFileSync('git', ['--version'], { encoding: 'utf8' })) ?? []
)
  .slice(1)
  .map(Number)
const configHooks = major > 2 || (major === 2 && minor >= 54)

const roots: string[] = []
afterEach(async () => {
  await removeTempDirs(roots.splice(0))
})

/** `main` one commit behind origin/main, whose commit adds a.dat under a `*.dat filter=sample` attribute. */
function project() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-base-programs-off-')))
  roots.push(root)
  writeFileSync(join(root, 'empty-gitconfig'), '')
  const env = {
    ...process.env,
    HOME: root,
    XDG_CONFIG_HOME: root,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(root, 'empty-gitconfig')
  }
  const repoPath = join(root, 'repo')
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repoPath, env, encoding: 'utf8', stdio: 'pipe' }).trim()
  execFileSync('git', ['init', '-q', '-b', 'main', repoPath], { env })
  git('config', 'user.name', 'Sample Person')
  git('config', 'user.email', 'sample@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  writeFileSync(join(repoPath, '.gitattributes'), '*.dat filter=sample\n')
  git('add', '-A')
  git('commit', '-qm', 'base')
  const localOid = git('rev-parse', 'HEAD')
  git('checkout', '-qb', 'upstream')
  writeFileSync(join(repoPath, 'a.dat'), 'stored\n')
  git('add', '-A')
  git('commit', '-qm', 'two')
  const remoteOid = git('rev-parse', 'HEAD')
  git('checkout', '-q', 'main')
  git('update-ref', 'refs/remotes/origin/main', remoteOid)
  git('branch', '-qD', 'upstream')
  // Written after the commits, as an agent in the checkout could.
  const marker = join(root, 'marker')
  const arm = (): void => {
    for (const event of ['reference-transaction', 'post-merge']) {
      git('config', '--add', 'hook.sample.event', event)
    }
    git('config', 'hook.sample.command', `echo hook >> "${marker}"`)
    git(
      'config',
      'filter.sample.smudge',
      `sh -c 'echo smudge >> "${marker}"; sed s/stored/SMUDGED/'`
    )
    const fsmonitor = join(root, 'fsmonitor.sh')
    writeFileSync(fsmonitor, `#!/bin/sh\necho fsmonitor >> "${marker}"\n`)
    chmodSync(fsmonitor, 0o755)
    git('config', 'core.fsmonitor', fsmonitor)
  }
  const ran = (): string[] =>
    existsSync(marker) ? [...new Set(readFileSync(marker, 'utf8').trim().split('\n'))] : []
  return { root, repoPath, env, git, localOid, remoteOid, ran, arm }
}

type Project = ReturnType<typeof project>

function realGit(p: Project): LocalBaseBranchGit {
  // The host's runner passes core.fsmonitor=false on every read (BAD-1477); the test runner does too.
  const exec = (args: string[], cwd: string, stdin?: string) =>
    new Promise<{ stdout: string }>((resolve, reject) => {
      const reads = args.includes('status') ? ['-c', 'core.fsmonitor=false'] : []
      const child = execFile(
        'git',
        [...reads, ...args],
        { cwd, env: p.env, encoding: 'utf8' },
        (error, stdout) => (error ? reject(error) : resolve({ stdout }))
      )
      child.stdin?.end(stdin ?? '')
    })
  const ownerOf = async (repoPath: string, fullRef: string) =>
    parseWorktreeList((await exec(['worktree', 'list', '--porcelain'], repoPath)).stdout).find(
      (wt) => wt.branch === fullRef
    )?.path
  return {
    exec,
    readBranchUse: async (repoPath, fullRef) => ({
      reserved: false,
      ownerPath: await ownerOf(repoPath, fullRef)
    }),
    updateRefUnlessInUse: async (repoPath, fullRef, args, stdin) => {
      if (await ownerOf(repoPath, fullRef)) {
        return false
      }
      await exec(args, repoPath, stdin)
      return true
    }
  }
}

describe.skipIf(!configHooks)('base branch writes with hooks a config names (BAD-1820)', () => {
  it('the Sync and its Undo run no reference-transaction hook from the config', async () => {
    const p = project()
    // Local commits on main, checked out nowhere: what Sync moves.
    p.git('checkout', '-q', '--detach')
    p.git(
      'update-ref',
      'refs/heads/main',
      p.git('commit-tree', '-p', p.localOid, '-m', 'local', `${p.localOid}^{tree}`)
    )
    const localOid = p.git('rev-parse', 'main')
    p.arm()
    const request = { localBranch: 'main', localOid, remoteOid: p.remoteOid }
    const synced = await syncLocalBaseBranchToRemote(realGit(p), p.repoPath, request)
    expect(synced.status).toBe('synced')
    expect(p.git('rev-parse', 'main')).toBe(p.remoteOid)
    expect(p.ran()).toEqual([])
    const backupBranch = synced.status === 'synced' ? synced.backupBranch : ''
    const undone = await undoLocalBaseBranchSync(realGit(p), p.repoPath, {
      ...request,
      backupBranch
    })
    expect(undone.status).toBe('restored')
    expect(p.ran()).toEqual([])
  }, 60_000)

  it('the fast-forward of a checked-out branch runs no post-merge hook, smudge filter or fsmonitor', async () => {
    const p = project()
    p.arm()
    await fastForwardCheckedOutLocalBaseBranch(realGit(p), {
      repoPath: p.repoPath,
      fullRef: 'refs/heads/main',
      remoteTrackingRef: 'refs/remotes/origin/main'
    })
    expect(p.git('rev-parse', 'main')).toBe(p.remoteOid)
    expect(p.ran()).toEqual([])
    expect(readFileSync(join(p.repoPath, 'a.dat'), 'utf8')).toBe('stored\n')
  }, 60_000)
})
