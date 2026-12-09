// BAD-1652: the fork's secret files (owner token, quote uses, device marks and approvals, webhooks)
// written without blocking the main thread. Upstream's writeSecureFileAsync publishes with a
// synchronous rename (so its shouldPublish check shares a turn with the publish) and writes
// synchronously on Windows; the fork's stores need neither, so this writer uses fs/promises
// throughout. The contract is upstream's: the file is staged beside the target, restricted to the
// user before any contents land, renamed into place, and the answer says whether user-only
// permissions hold. A write that fails rejects and leaves the target as it was.
import { randomBytes } from 'node:crypto'
import { chmod, mkdir, open, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { bestEffortFsyncDirectory } from '../../../shared/secure-storage/secure-file-async-write'
import { restrictWindowsDirectoryAsync } from '../../../shared/secure-storage/secure-path-windows-acl'
import { loadWindowsSecurityAsync } from '../../../shared/secure-storage/windows-security-addon'
import {
  findSecureDaclViolation,
  hardenedDaclSddl
} from '../../../shared/secure-storage/windows-secure-dacl'

export type ForkSecureWriteOptions = {
  /** fsync the file before the rename and its folder after. */
  durable?: boolean
  /** Publish nothing (and answer false) unless user-only permissions are confirmed. */
  ownerOnly?: boolean
  /** Asked once the file is staged, just before it is renamed into place: false publishes
   *  nothing (the staged file goes) and answers false. */
  stillWanted?: () => boolean
  /** false: the folder is made if missing but its mode and ACL are left alone (a file beside
   *  others in the data folder that was never a secret). Default true. */
  privateFolder?: boolean
}

/** Folders whose Windows ACL was asked for this process: it propagates to every descendant. */
const restrictedFolders = new Set<string>()

async function prepareFolder(dir: string, harden: boolean): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  if (!harden) {
    return
  }
  if (process.platform !== 'win32') {
    await chmod(dir, 0o700)
    return
  }
  if (!restrictedFolders.has(dir)) {
    restrictedFolders.add(dir)
    // Like upstream: never awaited (seconds on a large folder); a failure is retried next time.
    void restrictWindowsDirectoryAsync(dir).then((restricted) => {
      if (!restricted) {
        restrictedFolders.delete(dir)
      }
    })
  }
}

/** Sets the user-only DACL on a staged Windows file and reads it back (a filesystem such as FAT32
 *  accepts the descriptor and drops it); false when the addon is missing or the DACL does not hold. */
async function restrictStagedWindowsFile(path: string): Promise<boolean> {
  const security = await loadWindowsSecurityAsync()
  if ('error' in security) {
    return false
  }
  try {
    await security.addon.setDaclSddlAsync(path, hardenedDaclSddl(security.userSid, false))
    return (
      findSecureDaclViolation(security.addon.getDaclAces(path), security.userSid, false) === null
    )
  } catch {
    return false
  }
}

/** Creates the staged file restricted before any contents land; answers whether that held. */
async function stage(tmpFile: string, contents: string, durable: boolean): Promise<boolean> {
  if (process.platform !== 'win32') {
    const handle = await open(tmpFile, 'wx', 0o600)
    try {
      // The umask can strip bits from the mode but never add them; chmod sets exactly 0o600.
      await handle.chmod(0o600)
      await handle.writeFile(contents, 'utf8')
      if (durable) {
        await handle.sync()
      }
    } finally {
      await handle.close()
    }
    return true
  }
  // Windows ignores the mode: create the file empty, restrict its DACL, then write into it.
  await (await open(tmpFile, 'wx')).close()
  const restricted = await restrictStagedWindowsFile(tmpFile)
  if (!restricted) {
    return false
  }
  const handle = await open(tmpFile, 'r+')
  try {
    await handle.writeFile(contents, 'utf8')
    if (durable) {
      await handle.sync()
    }
  } finally {
    await handle.close()
  }
  return true
}

/** Tests: awaited before each write; a rejection stands for the app dying before it lands. */
let beforeWriteForTests: ((targetPath: string) => Promise<void>) | null = null

export function holdForkSecureWritesForTests(
  hold: ((targetPath: string) => Promise<void>) | null
): void {
  beforeWriteForTests = hold
}

/** Writes `contents` to `targetPath` as a user-only file without a synchronous call. */
export async function writeForkSecureFile(
  targetPath: string,
  contents: string,
  options: ForkSecureWriteOptions = {}
): Promise<boolean> {
  await beforeWriteForTests?.(targetPath)
  const dir = dirname(targetPath)
  await prepareFolder(dir, options.privateFolder !== false)
  const tmpFile = `${targetPath}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`
  let restricted: boolean
  try {
    restricted = await stage(tmpFile, contents, options.durable === true)
    if (!restricted) {
      // No user-only file could be made (a filesystem without ACLs): owner-only publishes nothing.
      await rm(tmpFile, { force: true })
      if (options.ownerOnly) {
        return false
      }
      return await writePlain(tmpFile, targetPath, contents, options.durable === true)
    }
    if (options.stillWanted && !options.stillWanted()) {
      await rm(tmpFile, { force: true })
      return false
    }
    await rename(tmpFile, targetPath)
  } catch (error) {
    await rm(tmpFile, { force: true })
    throw error
  }
  if (options.durable) {
    await bestEffortFsyncDirectory(dir)
  }
  return true
}

/** Upstream's fallback where the DACL cannot be set: the file is published plainly and the answer
 *  is false, so the caller knows its permissions are not restricted. */
async function writePlain(
  tmpFile: string,
  targetPath: string,
  contents: string,
  durable: boolean
): Promise<boolean> {
  const handle = await open(tmpFile, 'wx', 0o600)
  try {
    await handle.writeFile(contents, 'utf8')
    if (durable) {
      await handle.sync()
    }
  } finally {
    await handle.close()
  }
  await rename(tmpFile, targetPath)
  return false
}

/** JSON as upstream's writeDurableSecureJsonFile lays it out. */
export function writeForkSecureJson(
  targetPath: string,
  value: unknown,
  options: ForkSecureWriteOptions = { durable: true }
): Promise<boolean> {
  return writeForkSecureFile(targetPath, JSON.stringify(value, null, 2), options)
}
