// The fork's hooks in main-process-ready-foundation.ts behind one namespace import, with two of that
// file's own one-name imports, so the upstream file stays inside its line limit (BAD-1640).
export { forkPostReadyAppName, installForkReady } from './fork-ready-foundation-hooks'
export { initSshHostKeyStoreFile } from '../ssh/host-keys/ssh-host-key-store'
export { initOrcadHeldFenceTokenFile } from '../managed-server/activation/orcad-held-fence-tokens'
