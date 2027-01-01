// BAD-2358 (FORK.md "Backup of Orca's own state"): the daily backup, with real files and a sealing store of
// its own. What it catches: a key kept in the clear, backups written to the wrong disk, a notice every hour,
// and a clean-up that removes what this install did not write.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretSealing
} from '#shared/secure-storage/secret-store'
import { STATE_BACKUP_FILE } from '#shared/fork/state-backup-files'
import { parseBackupKey } from './state-backup-file'
import { openStateBackup } from './state-backup-restore'
import { runStateBackup } from './state-backup-run'
import { StateBackupService } from './state-backup-service'
import { usedDataFolder } from './state-backup.test-fixture'

const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const NOW = Date.UTC(2026, 10, 20, 12)
const folders: string[] = []
const made = (folder: string): string => {
  folders.push(folder)
  return folder
}

function sealing(how: SecretSealing): void {
  const turned = (bytes: Buffer): Buffer => Buffer.from(bytes.map((byte) => byte ^ 0x5a))
  setSecretStore({
    isEncryptionAvailable: () => how.kind !== 'none',
    encryptString: (text) => turned(Buffer.from(text)),
    decryptString: (cipher) => turned(cipher).toString(),
    describeProtectionGap: () => null,
    describeSealing: () => how
  })
}

function service(data: string): { backup: StateBackupService; told: string[] } {
  const told: string[] = []
  const backup = new StateBackupService({
    userDataPath: data,
    botsRoot: join(data, 'bots'),
    appVersion: '1.0.0',
    run: runStateBackup,
    tellFailed: (error) => told.push(error)
  })
  return { backup, told }
}

const settled = (backup: StateBackupService): Promise<void> =>
  vi.waitFor(async () => expect((await backup.status()).running).toBe(false), { timeout: 10_000 })

const disk = (): string => made(mkdtempSync(join(tmpdir(), 'orca-backup-disk-')))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  sealing({ kind: 'os-keychain' })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  _resetSecretStoreForTests()
  folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true }))
})

it('makes one a day, keeps the newest of its own, and never writes the key down', async () => {
  const data = made(usedDataFolder())
  const folder = disk()
  writeFileSync(join(folder, 'orca-backup-2001-01-01T000000.orcabackup'), 'not one of ours')
  const { backup, told } = service(data)
  await backup.look(NOW)
  expect(readdirSync(folder)).toHaveLength(1)

  const { key } = await backup.set({ on: true, folder, keep: 2 })
  await settled(backup)
  expect(readdirSync(folder)).toHaveLength(2)
  const first = (await backup.status()).last?.path ?? ''
  await backup.look(NOW + HOUR)
  expect(readdirSync(folder)).toHaveLength(2)
  for (const day of [1, 2, 3]) {
    await backup.look(NOW + day * DAY + HOUR)
  }
  const left = readdirSync(folder)
  expect(left).toHaveLength(3)
  expect(left).toContain('orca-backup-2001-01-01T000000.orcabackup')
  expect(left.map((name) => join(folder, name))).not.toContain(first)

  const saved = readFileSync(join(data, STATE_BACKUP_FILE), 'utf8')
  const hex = key?.replaceAll('-', '').toLowerCase() ?? 'none'
  expect(saved.toLowerCase()).not.toContain(hex)
  expect(JSON.stringify(vi.mocked(console.warn).mock.calls).toLowerCase()).not.toContain(hex)
  // Switched on again it is the same key, and it is not shown.
  expect((await backup.set({ on: true, folder })).key).toBeUndefined()
  await settled(backup)
  expect((await backup.key(false)).key).toBe(key)
  const opened = await openStateBackup(
    (await backup.status()).last?.path ?? '',
    parseBackupKey(key ?? '') ?? Buffer.alloc(0),
    { userDataPath: data }
  )
  expect(opened.manifest.bots).toBe(1)
  await opened.close()
  expect(told).toEqual([])
})

it('says once that the disk is gone, writes nothing in its place, and goes on when it is back', async () => {
  const data = made(usedDataFolder())
  const folder = disk()
  const { backup, told } = service(data)
  await backup.set({ on: true, folder })
  await settled(backup)
  const [file] = readdirSync(folder)
  const bytes = readFileSync(join(folder, file))

  // An unmounted disk leaves no folder, or an empty one.
  rmSync(folder, { recursive: true })
  await backup.look(NOW + DAY + HOUR)
  mkdirSync(folder)
  await backup.look(NOW + DAY + 2 * HOUR)
  await backup.look(NOW + DAY + 3 * HOUR)
  expect(readdirSync(folder)).toEqual([])
  expect(told).toEqual([expect.stringContaining('Is its disk connected?')])
  expect((await backup.status()).failure?.error).toContain('Is its disk connected?')

  writeFileSync(join(folder, file), bytes)
  await backup.look(NOW + DAY + 4 * HOUR)
  expect((await backup.status()).failure).toBeNull()
  rmSync(folder, { recursive: true })
  await backup.look(NOW + 2 * DAY + 5 * HOUR)
  expect(told).toHaveLength(2)
})

it('stays off where the key cannot be kept safe', async () => {
  sealing({ kind: 'none', reason: 'No keyring answers.' })
  const data = made(usedDataFolder())
  const folder = disk()
  const { backup } = service(data)
  await expect(backup.set({ on: true, folder })).rejects.toThrow('No keyring answers.')
  expect(await backup.status()).toMatchObject({
    on: false,
    hasKey: false,
    cannotProtectKey: 'No keyring answers.'
  })
  expect(readdirSync(folder)).toEqual([])
})

it('gives the earlier key once when a new one is made', async () => {
  const { backup } = service(made(usedDataFolder()))
  const { key } = await backup.set({ on: true, folder: disk() })
  await settled(backup)
  const renewed = await backup.key(true)
  expect(renewed.earlierKey).toBe(key)
  expect(renewed.key).not.toBe(key)
  expect(await backup.key(false)).toEqual({ key: renewed.key })
})
