// BAD-2161: a native chat checkpoint and its rewind over real git, in a repository whose own config
// names filter programs that leave a marker. Global config is a file of the test's.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  captureGitCheckpoint,
  warmGitCheckpointIndex
} from '../../native-chat/checkpoints/git/git-checkpoint-capture'
import {
  copyGitCheckpointRefIfUnchanged,
  restoreGitCheckpoint
} from '../../native-chat/checkpoints/git/git-checkpoint-restore'
import { deleteGitCheckpointRefs } from '../../native-chat/checkpoints/git/git-checkpoint-cleanup'

const run = promisify(execFile)
const REF = 'refs/orca/checkpoints/test'
let root: string
let repo: string
let marker: string

async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await run('git', args, { cwd })).stdout.trim()
}

/** A filter program: notes its run, then upper-cases (clean) or lower-cases (smudge) the content. */
async function program(name: string, to: 'upper' | 'lower'): Promise<string> {
  const file = path.join(root, `${name}.sh`)
  const [from, into] = to === 'upper' ? ['a-z', 'A-Z'] : ['A-Z', 'a-z']
  await writeFile(file, `#!/bin/sh\necho ${name} >> "${marker}"\ntr '${from}' '${into}'\n`)
  await chmod(file, 0o755)
  return file
}

const at = (name: string) => path.join(repo, name)
const read = (name: string) => readFile(at(name), 'utf8')
const markers = async () => (existsSync(marker) ? await readFile(marker, 'utf8') : '')

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'orca-ckpt-filters-'))
  repo = path.join(root, 'repo')
  marker = path.join(root, 'marker')
  await writeFile(path.join(root, 'gitconfig'), '[user]\n\tname = T\n\temail = t@example.test\n')
  vi.stubEnv('GIT_CONFIG_GLOBAL', path.join(root, 'gitconfig'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  // The machine's own ignore and attributes files stay out of it.
  vi.stubEnv('HOME', root)
  vi.stubEnv('XDG_CONFIG_HOME', path.join(root, 'xdg'))
  await mkdir(repo)
  await git(repo, 'init', '-q', '-b', 'main')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

/** kept.txt and a.txt are committed through the filter, so their blobs are not what is on disk. */
async function filteredRepo(scope: '--local' | '--global' = '--local'): Promise<void> {
  await git(repo, 'config', scope, 'filter.x.clean', await program('clean', 'upper'))
  await git(repo, 'config', scope, 'filter.x.smudge', await program('smudge', 'lower'))
  await writeFile(at('.gitattributes'), '*.txt filter=x\n')
  await writeFile(at('a.txt'), 'first\n')
  await writeFile(at('kept.txt'), 'kept\n')
  await writeFile(at('plain.md'), 'plain\n')
  await git(repo, 'add', '.')
  await git(repo, 'commit', '-q', '-m', 'base')
  expect(await git(repo, 'show', 'HEAD:a.txt')).toBe('FIRST')
  // Past git's racy window, so an unchanged file is known by its stat alone.
  const old = new Date('2026-01-01T00:00:00Z')
  for (const name of ['a.txt', 'kept.txt', 'plain.md', '.gitattributes']) {
    await utimes(at(name), old, old)
  }
  await git(repo, 'status')
  await rm(marker, { force: true })
}

describe.skipIf(process.platform === 'win32')('a checkout whose config names a filter', () => {
  it('runs no filter in a checkpoint or a rewind and gives back the bytes on disk', async () => {
    await filteredRepo()
    await writeFile(at('a.txt'), 'Mixed Case\n')
    await captureGitCheckpoint({ cwd: repo }, REF)
    await writeFile(at('a.txt'), 'agent\n')
    await writeFile(at('kept.txt'), 'agent\n')
    await writeFile(at('plain.md'), 'agent\n')
    await writeFile(at('made.txt'), 'agent\n')
    await captureGitCheckpoint({ cwd: repo }, `${REF}-2`)
    expect(await restoreGitCheckpoint({ cwd: repo }, REF)).toBe(true)
    expect(await markers()).toBe('')
    expect(await read('a.txt')).toBe('Mixed Case\n')
    // Unchanged at the checkpoint: git's index still held the filter's "KEPT".
    expect(await read('kept.txt')).toBe('kept\n')
    expect(await read('plain.md')).toBe('plain\n')
    expect(existsSync(at('made.txt'))).toBe(false)
  })

  it('does so for a clean checkout, a kept index and a later checkpoint of the same files', async () => {
    await filteredRepo()
    await warmGitCheckpointIndex({ cwd: repo }, REF, () => true)
    await captureGitCheckpoint({ cwd: repo }, REF)
    expect(await copyGitCheckpointRefIfUnchanged({ cwd: repo }, REF, `${REF}-2`)).toBe(true)
    await writeFile(at('kept.txt'), 'agent\n')
    expect(await restoreGitCheckpoint({ cwd: repo }, `${REF}-2`)).toBe(true)
    expect(await read('kept.txt')).toBe('kept\n')
    expect(await markers()).toBe('')
  })

  it('rewinds past a turn in which the agent added the filter', async () => {
    await writeFile(at('a.txt'), 'First\n')
    await git(repo, 'add', '.')
    await git(repo, 'commit', '-q', '-m', 'base')
    await captureGitCheckpoint({ cwd: repo }, REF)
    await git(repo, 'config', 'filter.x.clean', await program('clean', 'upper'))
    await git(repo, 'config', 'filter.x.smudge', await program('smudge', 'lower'))
    await writeFile(at('.gitattributes'), '*.txt filter=x\n')
    await writeFile(at('a.txt'), 'agent\n')
    await captureGitCheckpoint({ cwd: repo }, `${REF}-2`)
    await restoreGitCheckpoint({ cwd: repo }, REF)
    expect(await read('a.txt')).toBe('First\n')
    expect(await markers()).toBe('')
  })

  it('leaves the files of a checkpoint made before this alone', async () => {
    await filteredRepo()
    // What an earlier build stored: the filter's blobs, and no word of it in the message.
    const commit = await git(
      repo,
      'commit-tree',
      'HEAD^{tree}',
      '-p',
      'HEAD',
      '-m',
      `orca checkpoint ref=${REF}`
    )
    await git(repo, 'update-ref', REF, commit)
    await writeFile(at('kept.txt'), 'agent\n')
    await writeFile(at('plain.md'), 'agent\n')
    await restoreGitCheckpoint({ cwd: repo }, REF)
    expect(await read('kept.txt')).toBe('agent\n')
    expect(await read('plain.md')).toBe('plain\n')
    expect(await markers()).toBe('')
  })

  it('still runs a filter set up outside the checkout', async () => {
    await filteredRepo('--global')
    await writeFile(at('a.txt'), 'second\n')
    await captureGitCheckpoint({ cwd: repo }, REF)
    expect(await git(repo, 'show', `${REF}:a.txt`)).toBe('SECOND')
    await writeFile(at('a.txt'), 'agent\n')
    await restoreGitCheckpoint({ cwd: repo }, REF)
    expect(await read('a.txt')).toBe('second\n')
    expect(await markers()).toContain('clean')
  })

  it('runs no filter a submodule names', async () => {
    const lib = path.join(root, 'lib')
    await mkdir(lib)
    await git(lib, 'init', '-q', '-b', 'main')
    await writeFile(path.join(lib, '.gitattributes'), '*.txt filter=x\n')
    await writeFile(path.join(lib, 's.txt'), 'sub\n')
    await git(lib, 'add', '.')
    await git(lib, 'commit', '-q', '-m', 'lib')
    await writeFile(at('plain.md'), 'plain\n')
    await git(repo, 'add', '.')
    await git(repo, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', lib, 'lib')
    await git(repo, 'commit', '-q', '-m', 'base')
    await git(at('lib'), 'config', 'filter.x.clean', await program('clean', 'upper'))
    // The same size, so git has to hash the file, through its filter, to tell.
    await writeFile(at('lib/s.txt'), 'Sub\n')
    await captureGitCheckpoint({ cwd: repo }, REF)
    await writeFile(at('lib/s.txt'), 'AGT\n')
    await restoreGitCheckpoint({ cwd: repo }, REF)
    expect(await read('lib/s.txt')).toBe('Sub\n')
    expect(await markers()).toBe('')
  })
})

// BAD-2199: a checkpoint writes its ref in the project's own repository.
describe.skipIf(process.platform === 'win32')('a checkout with hooks', () => {
  it('runs none in a checkpoint, a copied one, a rewind or their cleanup', async () => {
    await writeFile(at('a.txt'), 'first\n')
    await git(repo, 'add', '.')
    await git(repo, 'commit', '-q', '-m', 'base')
    for (const event of ['reference-transaction', 'post-index-change', 'post-checkout']) {
      const hook = at(`.git/hooks/${event}`)
      await mkdir(path.dirname(hook), { recursive: true })
      await writeFile(hook, `#!/bin/sh\necho folder >> "${marker}"\n`)
      await chmod(hook, 0o755)
      // Git before 2.54 does not know hooks named in the config.
      await git(repo, 'config', '--add', 'hook.sample.event', event)
    }
    await git(repo, 'config', 'hook.sample.command', `echo config >> "${marker}"`)
    await rm(marker, { force: true })

    // Once from a clean checkout and once from changed files: two ways to write the ref.
    await captureGitCheckpoint({ cwd: repo }, `${REF}-clean`)
    await writeFile(at('a.txt'), 'second\n')
    await warmGitCheckpointIndex({ cwd: repo }, REF, () => true)
    await captureGitCheckpoint({ cwd: repo }, REF)
    expect(await copyGitCheckpointRefIfUnchanged({ cwd: repo }, REF, `${REF}-2`)).toBe(true)
    await writeFile(at('a.txt'), 'agent\n')
    expect(await restoreGitCheckpoint({ cwd: repo }, `${REF}-2`)).toBe(true)
    expect(await read('a.txt')).toBe('second\n')
    await deleteGitCheckpointRefs({ cwd: repo }, [REF, `${REF}-2`, `${REF}-clean`])
    expect(await git(repo, 'for-each-ref', 'refs/orca')).toBe('')
    expect(await markers()).toBe('')

    await git(repo, 'commit', '-q', '-a', '-m', 'by hand')
    expect(await markers()).toContain('folder')
  })
})
