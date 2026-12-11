// BAD-1729: the owner token file is signed with the device rows records' key, sealed by the OS
// keychain, so a script that writes its own token's hash there is refused. A file from before the
// key is signed once, at the first start with this build. Through the real token store, rows key and
// secret store in a temporary data folder; only the OS keychain is a stand-in.
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../../shared/secure-storage/secret-store'
import { ROWS_RECORD_SEALED_KEY_FILE } from '../../../shared/fork/pairing-files'
import { resetForkRowsRecordKeysForTests } from '../device-approval/rows-record-key'
import { testKeychain } from '../device-approval/rows-record-keychain.test-fixture'
import { setOrcadHostKeySourceForTests } from '../device-approval/rows-record-host-key'
import { OWNER_TOKEN_FILE, OwnerTokenStore } from './owner-token-store'

let dir: string
let keychain: SecretStore

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'owner-token-keyed-'))
  keychain = testKeychain()
  // No orcad on this host: its host key opens nothing here.
  setOrcadHostKeySourceForTests({ keyDir: join(dir, 'no-orcad'), machineIdentity: () => null })
})

afterEach(() => {
  setOrcadHostKeySourceForTests(null)
  _resetSecretStoreForTests()
  rmSync(dir, { recursive: true, force: true })
})

/** One start of the app on the data folder: the key is read again, the store made anew. */
function start(): OwnerTokenStore {
  setSecretStore(keychain)
  resetForkRowsRecordKeysForTests()
  return new OwnerTokenStore(dir)
}

const tokenFile = () => join(dir, OWNER_TOKEN_FILE)

/** What a script does: write the hash of a token it made into the owner token file. */
function writeTokenOutside(token: string, extra: Record<string, unknown> = {}): void {
  const sha256 = createHash('sha256').update(token, 'utf8').digest('hex')
  writeFileSync(tokenFile(), JSON.stringify({ version: 1, sha256, createdAt: 1, ...extra }))
}

/** The data folder as a build before BAD-1729 left it: a rows key with no mark, an unsigned token. */
function folderBeforeTheUpdate(token: string): void {
  writeFileSync(
    join(dir, ROWS_RECORD_SEALED_KEY_FILE),
    keychain.encryptString(randomBytes(32).toString('hex'))
  )
  writeTokenOutside(token)
}

it('refuses a token a script wrote over the minted one, with or without a made-up signature', async () => {
  const { token } = await start().mint()
  expect(await start().verify(token)).toBe(true)

  writeTokenOutside('orca-owner-planted')
  const after = start()
  expect(await after.verify('orca-owner-planted')).toBe(false)
  expect(await after.verify(token)).toBe(false)
  expect(await after.status()).toMatchObject({ exists: false })

  writeTokenOutside('orca-owner-planted', { mac: 'f'.repeat(64) })
  expect(await start().verify('orca-owner-planted')).toBe(false)
})

it('signs the token from before the key once at the first start, and refuses an unsigned one after', async () => {
  folderBeforeTheUpdate('orca-owner-from-before')
  const first = start()
  await first.adopt()
  expect(JSON.parse(readFileSync(tokenFile(), 'utf8'))).toHaveProperty('mac')
  expect(await first.verify('orca-owner-from-before')).toBe(true)
  expect(await start().verify('orca-owner-from-before')).toBe(true)

  // The key now says the adoption happened: a file a script writes later is not adopted.
  writeTokenOutside('orca-owner-planted')
  const later = start()
  expect(await later.verify('orca-owner-planted')).toBe(false)
  expect(await later.status()).toMatchObject({ exists: false })
  const { token } = await later.mint()
  expect(await start().verify(token)).toBe(true)
})

it('adopts nothing when the key is deleted and an unsigned token is written', async () => {
  folderBeforeTheUpdate('orca-owner-from-before')
  await start().adopt()
  rmSync(join(dir, ROWS_RECORD_SEALED_KEY_FILE))
  writeTokenOutside('orca-owner-planted')

  expect(await start().verify('orca-owner-planted')).toBe(false)
  expect(await start().verify('orca-owner-planted')).toBe(false)
})

it('refuses every token and mints none when the key cannot be opened this run', async () => {
  const { token } = await start().mint()
  keychain = testKeychain()
  const locked = start()
  expect(await locked.verify(token)).toBe(false)
  await expect(locked.mint()).rejects.toThrow(/cannot be signed/)
})
