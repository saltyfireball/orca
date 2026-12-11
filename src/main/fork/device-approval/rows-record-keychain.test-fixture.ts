// The OS keychain as Electron's safeStorage uses it, for tests of the device rows records' key: one
// AES key of its own, in Electron's `v10` format, never readable by orcad or a script.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import type { SecretStore } from '../../../shared/secure-storage/secret-store'

export function testKeychain(): SecretStore {
  const key = randomBytes(32)
  const prefix = Buffer.from('v10')
  return {
    isEncryptionAvailable: () => true,
    encryptString: (text) => {
      const iv = randomBytes(16)
      const cipher = createCipheriv('aes-256-cbc', key, iv)
      return Buffer.concat([prefix, iv, cipher.update(text, 'utf8'), cipher.final()])
    },
    decryptString: (sealed) => {
      if (!sealed.subarray(0, 3).equals(prefix)) {
        throw new Error('not sealed by the keychain')
      }
      const decipher = createDecipheriv('aes-256-cbc', key, sealed.subarray(3, 19))
      return Buffer.concat([decipher.update(sealed.subarray(19)), decipher.final()]).toString()
    },
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' })
  }
}
