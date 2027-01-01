// BAD-2374 (FORK.md "A device nobody uses loses its access"): a server paired with another one says it is
// a server, so the other keeps its pairing however seldom they talk.
import { FORK_SERVER_CLIENT_CAPABILITY } from '#shared/fork/unused-device-access'
import { forkIsHeadlessSettingsHost } from '../settings-cli/settings-cli-headless'

export function forkServerClientCapabilities(base: readonly string[]): readonly string[] {
  // orcad, or Electron under `orca serve`.
  return forkIsHeadlessSettingsHost() || process.argv.includes('--serve')
    ? [...base, FORK_SERVER_CLIENT_CAPABILITY]
    : base
}
