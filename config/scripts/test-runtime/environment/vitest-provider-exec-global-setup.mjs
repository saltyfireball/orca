// BAD-1646: real chat spawns go through orca-provider-exec. Only `pnpm test` built it, so a direct
// run (run-vitest.mjs, vitest --config) in a fresh checkout failed every such test with ENOENT.
// Cached by fingerprint: a no-op once built.
import { ensureUnpackagedProviderExec } from '../../native-build/posix/unpackaged-provider-exec.mjs'

export default function setup() {
  if (process.platform !== 'win32') {
    ensureUnpackagedProviderExec()
  }
}
