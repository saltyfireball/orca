// BAD-2358 (FORK.md "Backup of Orca's own state"): a data folder written by the app's own stores, backed up
// and restored on another one. What it catches: a credential or readable chat in the file, a backup that
// does not restore, and a restore or a clean-up that loses something.
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { openJournalDomainDatabase } from '../../native-chat/agent-session-journal/database/journal-domain-database'
import { acquireProfileStateMaintenance } from '../../persistence/profile-state/access/profile-state-access'
import { openProfileStateDatabaseReadOnly } from '../../persistence/profile-state/database/profile-state-database'
import { readProfileStateParsedSnapshot } from '../../persistence/profile-state/documents/profile-state-documents'
import {
  backupKeyText,
  newBackupKey,
  openBackupFile,
  parseBackupKey,
  writeBackupFile
} from './state-backup-file'
import { liveChatDatabase, liveItemDatabase } from './state-backup-layout'
import { openStateBackup } from './state-backup-restore'
import { writeStateBackup } from './state-backup-write'
import {
  backupJob,
  emptyDataFolder,
  PROFILE,
  profileDatabase,
  SECRET,
  UPLOAD,
  usedDataFolder,
  write
} from './state-backup.test-fixture'

const folders: string[] = []
const made = (folder: string): string => {
  folders.push(folder)
  return folder
}
const diskFolder = (): string => made(mkdtempSync(join(tmpdir(), 'orca-backup-disk-')))

afterEach(() => {
  folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true }))
})

/** Every file below a folder with its bytes, to prove that nothing changed; SQLite makes its own two
 *  helper files beside a database when it is read. */
function fingerprint(folder: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(folder, { recursive: true })
      .map(String)
      .filter((name) => !/-(wal|shm)$/.test(name) && statSync(join(folder, name)).isFile())
      .sort()
      .map((name) => [
        name,
        createHash('sha256')
          .update(readFileSync(join(folder, name)))
          .digest('hex')
      ])
  )
}

function profileOf(data: string): Record<string, unknown> {
  const opened = openProfileStateDatabaseReadOnly(profileDatabase(data), PROFILE)
  try {
    return readProfileStateParsedSnapshot(opened.db).state
  } finally {
    opened.db.close()
  }
}

async function restore(file: string, key: Buffer, data: string): Promise<string> {
  const opened = await openStateBackup(file, key, { userDataPath: data })
  const maintenance = acquireProfileStateMaintenance(data)
  try {
    return (await opened.apply(maintenance)).kept
  } finally {
    maintenance.release()
    await opened.close()
  }
}

describe('a backup of the state', () => {
  it('brings chats, bots, automations and settings to another computer, and keeps what was there', async () => {
    const used = made(usedDataFolder())
    const before = fingerprint(used)
    const job = backupJob(used, diskFolder())
    const { path } = await writeStateBackup(job)
    expect(fingerprint(used)).toEqual(before)

    const other = made(
      emptyDataFolder('other', {
        automations: [{ id: 'old', name: 'Old one' }],
        settings: { theme: 'light', opencodeSessionCookie: 'signed-in-here' }
      })
    )
    write(join(other, 'bots', 'ranger', 'SOUL.md'), 'Loud')
    write(join(other, 'bots', 'ranger', 'work.txt'), 'a workspace file')
    const key = parseBackupKey(backupKeyText(job.key).toLowerCase())
    const kept = await restore(path, key ?? newBackupKey(), other)

    expect(profileOf(other)).toMatchObject({
      repos: [{ displayName: 'rocket' }],
      automations: [{ name: 'Morning report' }],
      bots: [{ name: 'Ranger' }],
      settings: { theme: 'dark', opencodeSessionCookie: 'signed-in-here' },
      ui: { sidebarWidth: 321 }
    })
    const { db, readOnly } = openJournalDomainDatabase(liveChatDatabase(other))
    expect(readOnly).toBe(false)
    expect(db.prepare('SELECT payload_json FROM journal_items').all()).toEqual([
      { payload_json: '{"text":"the rocket leaves at noon"}' }
    ])
    const [chat] = db.prepare('SELECT record_json FROM agent_session_records').all()
    expect(JSON.parse(String(chat.record_json))).toMatchObject({
      conversationName: 'Plan the launch',
      lease: { claimStatus: 'released', ownerProcess: null, runtimeFence: 3 }
    })
    expect(db.prepare('SELECT key FROM agent_session_store_meta').all()).toEqual([
      { key: 'chat.deleted:chat-0' }
    ])
    db.close()
    const items = new Database(liveItemDatabase(other), { readonly: true })
    expect(items.prepare('SELECT title FROM items').all()).toEqual([{ title: 'Book the pad' }])
    items.close()
    const text = (...name: string[]): string => readFileSync(join(other, ...name), 'utf8')
    expect(text('bots', 'ranger', 'SOUL.md')).toBe('Careful and brief')
    expect(text('bots', 'ranger', 'memory', 'pad.md')).toBe('The pad is in the north')
    expect(text('bots', 'ranger', 'work.txt')).toBe('a workspace file')
    expect(text('agent-session-attachments', UPLOAD, 'photo.png')).toBe('a picture')

    expect(readFileSync(join(kept, 'bots', 'ranger', 'SOUL.md'), 'utf8')).toBe('Loud')
    const replaced = openProfileStateDatabaseReadOnly(
      join(kept, 'profile', 'profile-state.db'),
      PROFILE
    )
    expect(readProfileStateParsedSnapshot(replaced.db).state.automations).toEqual([
      { id: 'old', name: 'Old one' }
    ])
    replaced.db.close()
  })

  it('holds no credential, and nothing readable without the key', async () => {
    const used = made(usedDataFolder())
    const job = backupJob(used, diskFolder())
    const { path } = await writeStateBackup(job)
    const bytes = readFileSync(path).toString('latin1')
    for (const word of ['rocket', 'Ranger', 'Morning report', 'Plan the launch', used, SECRET]) {
      expect(bytes).not.toContain(word)
    }
    // Opened with the key, unpacked and read as bytes: free pages of a database count too.
    const other = made(emptyDataFolder('other'))
    const opened = await openStateBackup(path, job.key, { userDataPath: other })
    const unpacked = readdirSync(other, { recursive: true })
      .map(String)
      .filter(
        (name) => name.startsWith('fork-state-restore-') && statSync(join(other, name)).isFile()
      )
    expect(unpacked.length).toBeGreaterThan(6)
    for (const name of unpacked) {
      expect(readFileSync(join(other, name)).toString('latin1'), name).not.toContain(SECRET)
    }
    await opened.close()
    expect(existsSync(join(used, 'fork-state-backup-work'))).toBe(false)
  })

  it('changes nothing for a wrong key, a damaged file or a newer version', async () => {
    const job = backupJob(made(usedDataFolder()), diskFolder())
    const { path } = await writeStateBackup(job)
    const other = made(emptyDataFolder('other'))
    const before = fingerprint(other)
    const refused = (file: string, key: Buffer): Promise<unknown> =>
      openStateBackup(file, key, { userDataPath: other })

    await expect(refused(path, newBackupKey())).rejects.toThrow('This key does not open')
    const bytes = readFileSync(path)
    for (const at of [40, 400, bytes.length - 1]) {
      const damaged = Buffer.from(bytes)
      damaged[at] ^= 1
      writeFileSync(join(job.folder, 'damaged'), damaged)
      await expect(refused(join(job.folder, 'damaged'), job.key)).rejects.toThrow()
    }
    writeFileSync(join(job.folder, 'cut'), bytes.subarray(0, -500))
    await expect(refused(join(job.folder, 'cut'), job.key)).rejects.toThrow('damaged')
    const newer = bytes.toString('latin1').replace('"formatVersion":1', '"formatVersion":2')
    writeFileSync(join(job.folder, 'newer'), Buffer.from(newer, 'latin1'))
    await expect(refused(join(job.folder, 'newer'), job.key)).rejects.toThrow(
      'newer version of Orca'
    )
    expect(fingerprint(other)).toEqual(before)
  })

  it('removes only old files this install wrote, whatever their names are', async () => {
    const used = made(usedDataFolder())
    const folder = diskFolder()
    const first = backupJob(used, folder, { keep: 2 })
    const day = 24 * 60 * 60_000
    const own = [await writeStateBackup(first)]
    write(join(folder, 'orca-backup-2020-01-01T000000.orcabackup'), 'my holiday photos')
    await writeBackupFile(
      join(folder, 'orca-backup-2020-01-02T000000.orcabackup'),
      (await import('node:stream')).Readable.from([Buffer.from('x')]),
      newBackupKey(),
      { installId: 'another-computer', createdAt: 1 }
    )
    for (const days of [1, 2]) {
      own.push(await writeStateBackup({ ...first, now: first.now + days * day }))
    }
    expect(readdirSync(folder).sort()).toEqual([
      'orca-backup-2020-01-01T000000.orcabackup',
      'orca-backup-2020-01-02T000000.orcabackup',
      'orca-backup-2026-11-21T120000.orcabackup',
      'orca-backup-2026-11-22T120000.orcabackup'
    ])
    expect(own.map(({ removed }) => removed)).toEqual([0, 0, 1])
    await expect(openBackupFile(own[2].path, first.key, null)).resolves.toMatch(/^[0-9a-f]{64}$/)
  })

  it('does not make the folder of a disk that is not there', async () => {
    const folder = join(diskFolder(), 'not-mounted')
    await expect(writeStateBackup(backupJob(made(usedDataFolder()), folder))).rejects.toThrow(
      'Is its disk connected?'
    )
    expect(existsSync(folder)).toBe(false)
  })
})
