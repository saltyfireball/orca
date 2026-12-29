// BAD-2067: the first start on a new data folder has no orchestration database, which Orca makes at
// its first use. The start logs no error, what the tables take in that run is there during it and
// after a restart, and a database that was made and is gone or unreadable still logs its error. The
// bots DB worker's real handler, the real database file and the real announce method.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FORK_WORKER_CLEANUP_BOT_HOMES_METHOD } from '../../../shared/fork/worker-archive'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { FORK_WORKER_CLEANUP_METHODS } from '../../runtime/rpc/methods/fork/fork-worker-cleanup'
import {
  forkForgetPairedBotHomesOf,
  forkReadBotHomesClaims
} from '../worker-archive/worker-archive-parent-bot'
import {
  forkTableWritesSettled,
  noteForkTablesDatabaseOpen,
  resetForkTablesForTests
} from './fork-tables-client'
import { installForkTablesForTest, type ForkTablesTestHost } from './fork-tables.test-fixture'

let dir = ''
let file = ''
let db: OrchestrationDb | null = null
let tables: ForkTablesTestHost
let warned: string[]

/** The runtime's database access: made at its first use. */
const runtime = {
  parts: { orchestration: { getOrchestrationDb: () => (db ??= new OrchestrationDb(file)) } }
}

function announce(deviceId: string): Promise<unknown> {
  const method = FORK_WORKER_CLEANUP_METHODS.find(
    (entry) => entry.name === FORK_WORKER_CLEANUP_BOT_HOMES_METHOD
  )!
  const params = {
    installationId: 'install-example',
    homes: [{ workspaceKey: 'folder:home-wren', name: 'Wren' }]
  }
  const caller = {
    runtime,
    callerScope: { kind: 'runtime-paired', grants: [] },
    clientKind: 'runtime',
    pairedDeviceId: deviceId
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the announce reads only the caller fields and the database access above.
  return Promise.resolve(method.handler(method.params!.parse(params) as never, caller as never))
}

function closeDatabase(): void {
  db?.close()
  db = null
}

function loadErrors(): string[] {
  return warned.filter((line) => line.includes('.load failed'))
}

beforeEach(async () => {
  resetForkTablesForTests()
  warned = []
  vi.spyOn(console, 'warn').mockImplementation((...args) => {
    warned.push(args.map(String).join(' '))
  })
  dir = mkdtempSync(join(tmpdir(), 'fork-tables-first-start-'))
  file = join(dir, 'orchestration.db')
  tables = await installForkTablesForTest(file)
})

afterEach(() => {
  tables.close()
  closeDatabase()
  rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

it('starts clean on a new folder and keeps what its first run stored', async () => {
  // Starts before anything used the database find nothing, and nothing to report.
  await tables.restart()
  forkForgetPairedBotHomesOf('device-gone')
  await forkTableWritesSettled()
  expect(warned).toEqual([])

  await announce('device-home')
  const claims = [{ installationId: 'install-example', ownerDeviceId: 'device-home', homes: 1 }]
  expect(forkReadBotHomesClaims()).toEqual(claims)

  closeDatabase()
  await tables.restart()
  expect(forkReadBotHomesClaims()).toEqual(claims)
  await expect(announce('device-other')).rejects.toThrow(/Another paired computer/)
  expect(warned).toEqual([])
})

it('logs a database that was made and is gone, even when no table was ever written', async () => {
  runtime.parts.orchestration.getOrchestrationDb()
  noteForkTablesDatabaseOpen()
  await forkTableWritesSettled()
  closeDatabase()
  tables.close()
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(`${file}${suffix}`, { force: true })
  }

  tables = await installForkTablesForTest(file)
  expect(loadErrors()).toContainEqual(
    expect.stringMatching(/pairedBotHomes\.load failed.*does not exist/)
  )
})

it('logs a database that cannot be read', async () => {
  tables.close()
  writeFileSync(
    file,
    'not a database, only text that is long enough to be read as a header\n'.repeat(20)
  )
  tables = await installForkTablesForTest(file)
  expect(loadErrors()).toContainEqual(expect.stringMatching(/pairedBotHomes\.load failed/))
})
