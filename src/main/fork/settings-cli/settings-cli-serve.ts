// Settings from the CLI (FORK.md) on a desktop app started with --serve (BAD-1977): no window
// attaches there, so `registerSettingsHandlers` (run with the first window's core handlers) never
// ran and every `orca settings set` that changed a value failed with "not finished starting". The
// serve launch now keeps the same `settings:set` handler the Settings screen uses, built by
// `createSettingsSetHandler`, so its guards (the host-written keys of BAD-1964 among them),
// normalization and side effects run as they do on the desktop. A window that opens later
// registers its own handler, which replaces this one.
import type { Store } from '../../persistence/loading-store/store'
import type { AgentAwakeService } from '../../power/agent-awake-service'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { createSettingsSetHandler } from '../../ipc/settings/settings'
import { withEffectiveSharedCodexServersSetting } from '../../codex/app-server/shared-servers/codex-shared-server-rollout'
import { forkCaptureSettingsSet, forkHasSettingsSetHandler } from './settings-cli-apply'

/** From `launchServeMode`, before its RPC server starts. Keeps a handler a window already gave. */
export function forkCaptureServeSettingsSet(
  store: Store,
  agentAwakeService: AgentAwakeService | undefined
): void {
  if (forkHasSettingsSetHandler()) {
    return
  }
  // No window on this host, so no rail save is ever pending.
  const pendingRailSaves = new Set<Promise<GlobalSettings>>()
  forkCaptureSettingsSet(
    createSettingsSetHandler(store, agentAwakeService, pendingRailSaves, async () =>
      withEffectiveSharedCodexServersSetting(store.getSettings())
    )
  )
}
