// BAD-1713 (FORK.md "The device and share row records are keyed"): orcad's host key, read (never
// made or migrated) by a run whose own store is something else, so the rows key the OS keychain
// sealed in the Electron runtime has a copy orcad can open on the same data folder, and a key orcad
// sealed opens in Electron. Keep electron out of this file: orcad loads it.
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  decodeMasterKey,
  isTemporaryKeyDir,
  orcadSecretStateFileName,
  readStoredRecord
} from '../../orcad/credentials/orcad-secret-key-record'
import {
  deriveOrcadSealingKey,
  openOrcadSecret,
  orcadSealingKeyCheck,
  sealOrcadSecret
} from '../../orcad/credentials/orcad-secret-sealing'
import { profileStateAccessMachineIdentity } from '../../persistence/profile-state/access/profile-state-access-identity'

export type HostKeySealer = { seal(plainText: string): Buffer; open(sealed: Buffer): string }

type HostKeySource = { keyDir: string; machineIdentity: () => string | null }

let testSource: HostKeySource | null = null

/** orcad's sealing key where its record is already on this host (orcadCredentialRoot), else null. */
export function orcadHostKeySealer(dataDir: string): HostKeySealer | null {
  // Why: orcad seals nothing for a disposable data folder, so neither does a copy made for one.
  if (!testSource && isTemporaryKeyDir(dataDir)) {
    return null
  }
  try {
    const source = testSource ?? {
      keyDir: join(homedir(), '.orca'),
      machineIdentity: profileStateAccessMachineIdentity
    }
    const machineId = source.machineIdentity()
    const read = readStoredRecord(join(source.keyDir, orcadSecretStateFileName(machineId)))
    if (read.kind !== 'record' || read.stored.backend !== 'host-file') {
      return null
    }
    const master = decodeMasterKey(read.stored.key)
    const binding = read.stored.hostBound ? machineId : ''
    if (!master || binding === null) {
      return null
    }
    const key = deriveOrcadSealingKey(master, binding)
    if (orcadSealingKeyCheck(key) !== read.stored.check) {
      return null
    }
    return {
      seal: (plainText) => sealOrcadSecret(key, plainText),
      open: (sealed) => openOrcadSecret(key, sealed)
    }
  } catch {
    return null
  }
}

/** Tests: read orcad's key record from `source` (null: the real one) for any data folder. */
export function setOrcadHostKeySourceForTests(source: HostKeySource | null): void {
  testSource = source
}
