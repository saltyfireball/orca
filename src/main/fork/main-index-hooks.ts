// The fork's desktop app hooks, installed by src/main/index.ts right after upstream's quit handlers.
// That upstream file sits at max-lines, so they ride its quit handler call (BAD-1640; since the
// v1.4.310 merge, through the import of `installMainProcessQuitHandlers` from here), in the order
// they ran there. Each reads the main process state when it runs, not when it is installed.
import { app, Notification } from 'electron'
import { mainProcessState as state } from '../startup/main-process-state'
import { installForkRestartGuard } from './restart-guard/restart-guard'
import { startForkBoundaryCompaction } from './boundary-compaction/boundary-compaction-bridge'
import { installForkChatSleepBridge } from './chat-sleep/chat-sleep-bridge'
import { installForkMemoryWatch } from './memory-truth/memory-watch'
import { installForkAgentQueueApp } from './agent-queue/agent-queue-ipc'
import { installForkGateApp } from './gate/gate-ipc'
import { installForkProjectApps } from './projects-app-hooks'
import { installForkChatBridges } from './chat-bridges-app-hooks'
import { installForkMcpProfilesApp } from './mcp-profiles/mcp-profiles-ipc'
import { installForkUsageLedger, forkUsageLedgerStoreReader } from './usage-ledger/usage-ledger-ipc'
import { installForkSyncStatusBridge } from './sync-status/sync-status-bridge'
import { installForkApfsCloneSettingsReader } from './apfs-clone/apfs-clone-settings-reader'
import { installForkSkillCommandBridge } from './skill-kill-list/skill-command-bridge'
import { installForkIdleRecoveryBridge } from './idle-recovery/idle-recovery-bridge'
import { setIdleRecoveryDesktopNotifier } from './idle-recovery/idle-recovery-notify'
import { setForkPairingPersonSettings } from './pairing-person/pairing-person-gate'
import { startForkIdleRecovery } from './idle-recovery/idle-recovery-service'
import { installMainProcessQuitHandlers as installUpstreamQuitHandlers } from '../startup/quit/main-process-quit'
import { installForkNativeBrandText } from './brand/fork-native-brand-text'
import { dropInheritedOsc7577Token } from './program-resume/osc7577-token-env'

/** Upstream's quit handlers, then the fork's app hooks, for index.ts's one call. */
export function installMainProcessQuitHandlers(): void {
  installUpstreamQuitHandlers()
  installForkMainApp()
}

export function installForkMainApp(): void {
  // BAD-1230: before any pane or ssh process starts.
  dropInheritedOsc7577Token()
  // BAD-1950: native dialogs and notification titles say Blackfish.
  installForkNativeBrandText()
  installForkRestartGuard()
  installForkChatSleepBridge()
  // SLRM-2099: memory warning, notification and the opt-in launch pause.
  installForkMemoryWatch(() => state.store?.getSettings())
  // SLRM-2098: the agent launch queue, off unless switched on.
  installForkAgentQueueApp(() => state.store?.getSettings())
  // BAD-2016: build slots behind `orca gate run`.
  installForkGateApp(() => state.store?.getSettings())
  installForkChatBridges() // Chat stall, limit resume, guards, worker cleanup (FORK.md).
  // MCP profiles; every chat loads every server until profiles are set.
  installForkMcpProfilesApp(() => state.store?.getSettings())
  // SLRM-2270: APFS clones for new worktrees on macOS.
  installForkApfsCloneSettingsReader(() => state.store?.getSettings())
  // SLRM-2103/2104: the usage ledger behind the cache-cold cue and the usage report.
  installForkUsageLedger(() => forkUsageLedgerStoreReader(state.store))
  installForkSyncStatusBridge()
  // SLRM-2269, SLRM-2394: snoozed workspaces and chats, and branch clashes (FORK.md).
  installForkProjectApps(() => state.store?.getSettings())
  // Idle recovery and the Decision inbox, off unless switched on (FORK.md).
  installForkIdleRecoveryBridge()
  installForkSkillCommandBridge()
  setIdleRecoveryDesktopNotifier((title, body) => {
    if (Notification.isSupported()) {
      new Notification({ title, body }).show()
    }
  })
  // BAD-1374: the owner notice of a pairing link reads the inbox's notify targets.
  setForkPairingPersonSettings(() => state.store?.getSettings())
  startForkIdleRecovery(() => state.store?.getSettings(), {
    store: () => state.store,
    runtime: () => state.core.runtime
  })
  // Boundary compaction, off unless switched on (FORK.md).
  startForkBoundaryCompaction(() => state.store?.getSettings(), { store: () => state.store })
  // SLRM-2267: endpoint failover between a saved server's routes (FORK.md). Loaded on ready, not
  // statically: its manual-disconnect read reaches the desktop browser bridge, which upstream
  // keeps out of main's startup chunk (v1.4.312).
  void app
    .whenReady()
    .then(() => import('./endpoint-failover/endpoint-failover-install'))
    .then(({ startForkEndpointFailover }) =>
      startForkEndpointFailover(() => state.store?.getSettings())
    )
    .catch((error: unknown) =>
      console.warn(`[fork-endpoint-failover] start failed: ${String(error)}`)
    )
}
