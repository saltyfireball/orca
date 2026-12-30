// Fork test (BAD-2198): a chat's rewind on Windows never writes through a junction. Real git in
// throwaway folders; the junction cases go through the real rewind service.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from '../../sqlite/sync-database'
import { captureGitCheckpoint } from '../../native-chat/checkpoints/git/git-checkpoint-capture'
import { RawWorkspaceBackup } from '../../native-chat/checkpoints/git/git-checkpoint-raw-backup'
import { restoreGitCheckpoint } from '../../native-chat/checkpoints/git/git-checkpoint-restore'
import { RewindCheckpointService } from '../../native-chat/checkpoints/rewind-checkpoint-service'
import { sqliteCheckpointStorage } from '../../native-chat/checkpoints/rewind-checkpoint-sqlite-storage.test-fixture'
import { forkLeftOutNames, type RewindLinks } from './rewind-links'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'

installRealWorkerThreadChildProcesses()

const windows = process.platform === 'win32'
let root = ''
let repo = ''
let outside = ''
let db: Database.Database
let service: RewindCheckpointService
const warnings: string[] = []

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' })
const read = (...parts: string[]) => readFile(path.join(...parts), 'utf8')

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-rewind-links-')))
  await writeFile(path.join(root, 'gitconfig'), '[user]\n\tname = T\n\temail = t@example.test\n')
  vi.stubEnv('GIT_CONFIG_GLOBAL', path.join(root, 'gitconfig'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  // The machine's own ignore file stays out of it.
  vi.stubEnv('XDG_CONFIG_HOME', path.join(root, 'xdg'))
  repo = path.join(root, 'repo')
  outside = path.join(root, 'outside')
  await mkdir(path.join(repo, 'lib'), { recursive: true })
  await mkdir(outside)
  await writeFile(path.join(repo, 'a.txt'), 'one\n')
  await writeFile(path.join(repo, 'lib', 'x.txt'), 'committed\n')
  git('init', '-q', '-b', 'main')
  git('add', '.')
  git('commit', '-q', '-m', 'base')
  const opened = sqliteCheckpointStorage()
  db = opened.db
  warnings.length = 0
  service = new RewindCheckpointService(opened.storage, {
    warn: (message, fields) => warnings.push(`${message} ${String(fields?.error ?? '')}`),
    error: () => {}
  })
})

afterEach(async () => {
  db.close()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

const capture = (itemId: string) =>
  service.captureTurnBaseline({ sessionId: 's', itemId, cwd: repo, wslDistro: null })
const rewind = (itemId: string) =>
  service.restoreForRewind({
    sessionId: 's',
    itemId,
    operationId: 'op',
    isWorkspaceBusy: async () => false
  })

async function junctionForLib(): Promise<void> {
  await rm(path.join(repo, 'lib'), { recursive: true })
  await symlink(outside, path.join(repo, 'lib'), 'junction')
}

describe.runIf(windows)('a rewind past a real junction on Windows', () => {
  it.each([
    ['holds the same name', { 'x.txt': 'outside\n' }],
    ['lacks the name', {}],
    ['holds another new file', { 'other.txt': 'outside\n' }]
  ])('writes nothing outside when the outside folder %s', async (_name, files) => {
    await capture('turn')
    await junctionForLib()
    for (const [name, text] of Object.entries(files)) {
      await writeFile(path.join(outside, name), text)
    }
    await writeFile(path.join(repo, 'a.txt'), 'agent\n')
    const outcome = await rewind('turn')
    const seen: Record<string, string> = {}
    for (const name of await readdir(outside)) {
      seen[name] = await read(outside, name)
    }
    expect({
      outcome,
      warnings,
      seen,
      a: await read(repo, 'a.txt'),
      linked:
        existsSync(path.join(repo, 'lib')) && (await lstat(path.join(repo, 'lib'))).isSymbolicLink()
    }).toEqual({
      outcome: { ok: true, leftOut: ['lib'] },
      warnings: [],
      seen: files,
      a: 'one\n',
      linked: true
    })
  })
})

// No junctions here: a symlink that an exclude hides from git stands in for one. Git on macOS and Linux
// never writes through it, but would replace it with a folder.
describe.skipIf(windows)('a rewind where git follows links', () => {
  const REF = 'refs/orca/checkpoints/test'
  const follow = async (gitFollowsLinks: boolean) => {
    const links: RewindLinks = { found: new Set(), gitFollowsLinks }
    const backup = await RawWorkspaceBackup.create(root, 'op')
    await restoreGitCheckpoint({ cwd: repo, forkLinks: links }, REF, { backup })
    return forkLeftOutNames(repo, links)
  }

  it('leaves the link and what is behind it, names it, and rewinds the rest', async () => {
    await mkdir(path.join(repo, 'src', 'deep'), { recursive: true })
    await writeFile(path.join(repo, 'src', 'deep', 'y.txt'), 'kept\n')
    await captureGitCheckpoint({ cwd: repo }, REF)
    await rm(path.join(repo, 'src', 'deep'), { recursive: true })
    await symlink(outside, path.join(repo, 'src', 'deep'))
    await junctionForLib()
    await writeFile(path.join(repo, '.git', 'info', 'exclude'), '/lib\n/src/deep\n')
    await writeFile(path.join(repo, 'a.txt'), 'agent\n')

    expect(await follow(true)).toEqual(['lib', 'src/deep'])
    expect(await readdir(outside)).toEqual([])
    expect((await lstat(path.join(repo, 'lib'))).isSymbolicLink()).toBe(true)
    expect(await read(repo, 'a.txt')).toBe('one\n')
  })

  it('goes by git where git replaces the link', async () => {
    await captureGitCheckpoint({ cwd: repo }, REF)
    await junctionForLib()
    await writeFile(path.join(repo, 'a.txt'), 'agent\n')
    expect(await follow(false)).toBeUndefined()
    expect(await readdir(outside)).toEqual([])
    expect(await read(repo, 'lib', 'x.txt')).toBe('committed\n')
    expect(await read(repo, 'a.txt')).toBe('one\n')
  })
})
