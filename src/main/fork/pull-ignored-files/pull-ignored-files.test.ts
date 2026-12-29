// Fork test (BAD-2189, BAD-2200): Pull, Sync, the rebase on base, Cherry-pick and Revert never replace
// a file git ignores, such as a local .env. The real entry points against real git.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { gitFastForward, gitFetch, gitPull } from '../../git/remotes/remote'
import { gitPullRebaseFromBase } from '../../git/remotes/remote-rebase'
import { applyCommit } from '../../git/worktrees/checkout/commit-actions'
import { createLocalGitProvider } from '../../providers/git/local-provider'
import { invalidateGitUpstreamStatusReads } from '../../git/source-control/upstream/upstream'

let root = ''
let work = ''
let other = ''

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'commit.gpgSign=false', '-c', 'core.autocrlf=false', ...args], {
    cwd,
    stdio: 'pipe',
    encoding: 'utf8'
  }).trim()

async function put(cwd: string, name: string, content: string): Promise<void> {
  await mkdir(dirname(join(cwd, name)), { recursive: true })
  await writeFile(join(cwd, name), content)
}

async function commit(cwd: string, files: Record<string, string>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    await put(cwd, name, content)
    git(cwd, 'add', '-f', '--', name)
  }
  git(cwd, 'commit', '-qm', Object.keys(files).join(' '))
}

async function upstream(files: Record<string, string>): Promise<void> {
  await commit(other, files)
  git(other, 'push', '-q', 'origin', 'topic')
}

const read = (name: string) => readFile(join(work, name), 'utf8')
const head = () => git(work, 'rev-parse', 'HEAD')

beforeEach(async () => {
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  invalidateGitUpstreamStatusReads()
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-pull-ignored-')))
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-global-gitconfig'))
  work = join(root, 'work')
  other = join(root, 'other')
  git(root, 'init', '-q', '--bare', 'remote.git')
  git(root, 'init', '-q', 'work')
  for (const [key, value] of [
    ['user.name', 'Orca Test'],
    ['user.email', 'orca@example.invalid'],
    ['pull.rebase', 'false']
  ]) {
    git(work, 'config', key!, value!)
  }
  git(work, 'remote', 'add', 'origin', join(root, 'remote.git'))
  await commit(work, { 'file.txt': 'base\n', '.gitignore': '.env\ncache\nlogs/\n' })
  git(work, 'branch', '-M', 'topic')
  git(work, 'push', '-q', '-u', 'origin', 'topic')
  git(root, 'clone', '-q', '-b', 'topic', join(root, 'remote.git'), 'other')
  git(other, 'config', 'user.name', 'Orca Test')
  git(other, 'config', 'user.email', 'orca@example.invalid')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  invalidateGitUpstreamStatusReads()
  await rm(root, { recursive: true, force: true })
})

let local = 0
const localCommit = () => commit(work, { 'local.txt': `local ${(local += 1)}\n` })
const target = { remoteName: 'origin', branchName: 'topic' }

const ways: [string, () => Promise<unknown>][] = [
  ['Pull that fast-forwards', () => gitPull(work)],
  ['Pull of a named branch', () => gitPull(work, target)],
  ['Fast-forward', () => gitFastForward(work)],
  ['Pull that merges', () => localCommit().then(() => gitPull(work))],
  [
    'Pull that rebases',
    async () => {
      await localCommit()
      git(work, 'config', 'pull.rebase', 'true')
      return gitPull(work)
    }
  ],
  [
    'Sync',
    async () => {
      await localCommit()
      await gitFetch(work, undefined, {}, true)
      return gitPull(work, undefined, {}, true)
    }
  ],
  ['Rebase on base', () => localCommit().then(() => gitPullRebaseFromBase(work, 'origin/topic'))]
]

// Each case spawns dozens of real git processes, slow when other test files run beside it.
describe.each(ways)('%s', { timeout: 30_000 }, (_name, run) => {
  it('stops before it replaces an ignored file and names it', async () => {
    await put(work, '.env', 'SECRET=local\n')
    await upstream({ '.env': 'SECRET=upstream\n', 'new.txt': 'new\n' })
    await expect(run()).rejects.toThrow(/ignored files? would be overwritten.*: \.env\./)
    expect(await read('.env')).toBe('SECRET=local\n')
    expect(existsSync(join(work, 'new.txt'))).toBe(false)
    expect(git(work, 'status', '--porcelain')).toBe('')

    await rm(join(work, '.env'))
    await run()
    expect(await read('.env')).toBe('SECRET=upstream\n')
  })

  it('takes other files as before', async () => {
    await put(work, '.env', 'SECRET=local\n')
    await upstream({ 'new.txt': 'new\n', 'file.txt': 'changed\n' })
    await run()
    expect(await read('new.txt')).toBe('new\n')
    expect(await read('file.txt')).toBe('changed\n')
    expect(await read('.env')).toBe('SECRET=local\n')
  })
})

// Real git processes, as above.
describe('which files count', { timeout: 30_000 }, () => {
  it('sees an ignored file in the way of a folder, and an ignored folder in the way of a file', async () => {
    await put(work, 'cache', 'local file\n')
    await put(work, 'logs/today.txt', 'local log\n')
    await upstream({ 'cache/deep/entry.txt': 'x\n', logs: 'x\n' })
    const before = head()
    await expect(gitPull(work)).rejects.toThrow(/: cache, logs\/today\.txt\./)
    expect(head()).toBe(before)
    expect(await read('cache')).toBe('local file\n')
    expect(await read('logs/today.txt')).toBe('local log\n')
  })

  it('lets a merge keep a file this branch stopped tracking, and stops when it would come back', async () => {
    await upstream({ '.env': 'SECRET=shared\n' })
    await gitPull(work)
    git(work, 'rm', '-q', '--cached', '.env')
    git(work, 'commit', '-qm', 'stop tracking .env')
    await put(work, '.env', 'SECRET=local\n')
    await upstream({ 'new.txt': 'new\n' })
    // A rebase checks out the upstream's .env first.
    await expect(gitPullRebaseFromBase(work, 'origin/topic')).rejects.toThrow(/: \.env\./)
    await gitPull(work)
    expect(await read('new.txt')).toBe('new\n')
    expect(await read('.env')).toBe('SECRET=local\n')
    // Changed there and removed here: the conflict would write the upstream's copy.
    await upstream({ '.env': 'SECRET=changed\n' })
    await expect(gitPull(work)).rejects.toThrow(/: \.env\./)
    expect(await read('.env')).toBe('SECRET=local\n')
  })
})

// BAD-2200. Real git processes, as above.
describe('Cherry-pick and Revert', { timeout: 30_000 }, () => {
  const stopTracking = async (name: string) => {
    git(work, 'rm', '-q', '--cached', name)
    git(work, 'commit', '-qm', `stop tracking ${name}`)
    return head()
  }

  it('refuses a cherry-pick that would replace an ignored file and names it', async () => {
    await put(work, '.env', 'SECRET=local\n')
    await commit(other, { '.env': 'SECRET=picked\n', 'new.txt': 'new\n' })
    git(work, 'fetch', '-q', other, 'topic')
    const before = head()
    const picked = git(work, 'rev-parse', 'FETCH_HEAD')
    expect(await applyCommit(work, 'cherry-pick', picked)).toEqual({
      outcome: 'refused',
      message: expect.stringMatching(
        /^This ignored file would be overwritten by the cherry-pick: \.env\./
      )
    })
    expect(await read('.env')).toBe('SECRET=local\n')
    expect(head()).toBe(before)
    expect(git(work, 'status', '--porcelain')).toBe('')

    await rm(join(work, '.env'))
    expect(await applyCommit(work, 'cherry-pick', picked)).toMatchObject({ outcome: 'landed' })
    expect(await read('.env')).toBe('SECRET=picked\n')
  })

  it('refuses one that changes a file this branch no longer tracks', async () => {
    await upstream({ '.env': 'SECRET=shared\n' })
    await gitPull(work)
    await stopTracking('.env')
    await put(work, '.env', 'SECRET=local\n')
    await commit(other, { '.env': 'SECRET=changed\n' })
    git(work, 'fetch', '-q', other, 'topic')
    expect(
      await applyCommit(work, 'cherry-pick', git(work, 'rev-parse', 'FETCH_HEAD'))
    ).toMatchObject({ outcome: 'refused', message: expect.stringContaining(': .env.') })
    expect(await read('.env')).toBe('SECRET=local\n')
  })

  it('refuses a revert that would bring back a file ignored now', async () => {
    await commit(work, { '.env': 'SECRET=old\n' })
    const removal = await stopTracking('.env')
    await put(work, '.env', 'SECRET=local\n')
    // What a paired computer's git.revert runs on the host.
    expect(await createLocalGitProvider().applyCommit(work, 'revert', removal)).toEqual({
      outcome: 'refused',
      message: expect.stringMatching(
        /^This ignored file would be overwritten by the revert: \.env\./
      )
    })
    expect(await read('.env')).toBe('SECRET=local\n')
    expect(head()).toBe(removal)
  })

  it('takes and reverts other commits as before', async () => {
    await put(work, '.env', 'SECRET=local\n')
    await commit(other, { 'new.txt': 'new\n', 'file.txt': 'changed\n' })
    git(work, 'fetch', '-q', other, 'topic')
    expect(
      await applyCommit(work, 'cherry-pick', git(work, 'rev-parse', 'FETCH_HEAD'))
    ).toMatchObject({ outcome: 'landed' })
    expect(await read('new.txt')).toBe('new\n')
    expect(await applyCommit(work, 'revert', head())).toMatchObject({ outcome: 'landed' })
    expect(existsSync(join(work, 'new.txt'))).toBe(false)
    expect(await read('file.txt')).toBe('base\n')
    expect(await read('.env')).toBe('SECRET=local\n')
  })
})
