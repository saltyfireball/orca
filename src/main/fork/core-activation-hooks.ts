// Fork hooks for core-runtime-activation.ts, orcad's start-up. That upstream file sits at max-lines,
// so its orcad-lifecycle and orcad-schedulers imports come through here with the fork's hooks, one
// namespace import (BAD-1640). profiles-host-load.test.ts keeps `installForkHeadlessHost` real when it stands in
// for this module.
import { installForkLinearTokenCommandSource } from './linear-token-command/linear-token-command-source'
import { installForkStablyCloudSource } from './stably-cloud/stably-cloud-source'

export {
  startOrcadAgentSessionRecordStoreOpen,
  stopOrcadStructuredAgentSessions
} from '../orcad/host-lifecycle/orcad-lifecycle'
export {
  orcadSchedulersKeepHostBusy,
  startOrcadSchedulers
} from '../orcad/host-runtime/orcad-schedulers'
export { installForkHeadlessHost } from './headless-host'
export { installForkPauseAllState } from './pause-all/pause-all-state'
export { startForkRuntimeSettleServices } from './runtime-settle-hooks'

/** BAD-896, BAD-1387: before any cloud install, and before the first Linear call reads its connection. */
export function installForkSettingsSources(store: { getSettings: () => unknown }): void {
  installForkStablyCloudSource(() => store.getSettings())
  installForkLinearTokenCommandSource(() => store.getSettings())
}
