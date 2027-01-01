// BAD-2358: fork-state-backup.json: where backups go, this install's id, the sealed key and how the last
// ones went. The key is sealed by the app's secret store and is never in the file as text.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { isFileMissing } from '#shared/errors/errno-code'
import { STATE_BACKUP_KEEP_DEFAULT } from '#shared/fork/state-backup'
import { STATE_BACKUP_FILE } from '#shared/fork/state-backup-files'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { getSecretStore, hasSecretStore } from '#shared/secure-storage/secret-store'
import { writeForkSecureJson } from '../secure-write/fork-secure-write'

const SavedSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    on: z.boolean(),
    folder: z.string().nullable(),
    keep: z.number(),
    installId: z.string(),
    sealedKey: z.string().nullable(),
    last: z.object({ at: z.number(), path: z.string(), bytes: z.number() }).nullable(),
    failure: z.object({ at: z.number(), error: z.string() }).nullable()
  })
)
export type SavedStateBackup = z.infer<typeof SavedSchema>

const fileOf = (userDataPath: string): string => join(userDataPath, STATE_BACKUP_FILE)

/** Rejects for a file that is there and cannot be read: a new install id or key would be a loss. */
export async function readStateBackupFile(
  userDataPath: string,
  newInstallId: () => string
): Promise<SavedStateBackup> {
  let text: string
  try {
    text = await readFile(fileOf(userDataPath), 'utf8')
  } catch (error) {
    if (!isFileMissing(error)) {
      throw error
    }
    return {
      version: 1,
      on: false,
      folder: null,
      keep: STATE_BACKUP_KEEP_DEFAULT,
      installId: newInstallId(),
      sealedKey: null,
      last: null,
      failure: null
    }
  }
  return SavedSchema.parse(JSON.parse(text))
}

export async function writeStateBackupFile(
  userDataPath: string,
  saved: SavedStateBackup
): Promise<void> {
  const written = await writeForkSecureJson(fileOf(userDataPath), saved, {
    durable: true,
    ownerOnly: true,
    privateFolder: false
  })
  if (!written) {
    throw new Error(`${STATE_BACKUP_FILE} could not be written for this user only`)
  }
}

/** Why the key cannot be kept safe here, or who can read it where there is no keychain. */
export function keyProtection(): { refusal: string | null; warning: string | null } {
  const sealing = hasSecretStore() ? getSecretStore().describeSealing?.() : undefined
  switch (sealing?.kind) {
    case 'os-keychain':
      return { refusal: null, warning: null }
    case 'host-key':
      return { refusal: null, warning: sealing.warning }
    case 'none':
    case undefined:
      return {
        refusal: sealing?.reason ?? 'This computer has no protected store for the key.',
        warning: null
      }
  }
}

export async function sealKey(key: Buffer): Promise<string> {
  const { refusal } = keyProtection()
  if (refusal) {
    throw new Error(`The backup stays off: its key cannot be kept safe here. ${refusal}`)
  }
  const store = getSecretStore()
  const text = key.toString('hex')
  return (await (store.encryptStringAsync?.(text) ?? store.encryptString(text))).toString('base64')
}

export async function unsealKey(sealed: string): Promise<Buffer> {
  const store = getSecretStore()
  const cipher = Buffer.from(sealed, 'base64')
  try {
    const text = await (store.decryptStringAsync?.(cipher) ?? store.decryptString(cipher))
    if (/^[0-9a-f]{64}$/.test(text)) {
      return Buffer.from(text, 'hex')
    }
  } catch {
    // Said below, without what the store answered.
  }
  throw new Error(
    'The backup key could not be read from the protected store of this computer. If that stays so, make a new key.'
  )
}
