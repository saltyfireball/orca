// Fork test (BAD-2198): a chat's rewind on Windows never writes through a junction. The real rewind
// service over real git, in throwaway folders.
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
import { RewindCheckpointService } from '../../native-chat/checkpoints/rewind-checkpoint-service'
import { sqliteCheckpointStorage } from '../../native-chat/checkpoints/rewind-checkpoint-sqlite-storage.test-fixture'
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
    warn: (message, fields) => warnings.push(`${message} ${String(fields?.error ?? '')}`)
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
