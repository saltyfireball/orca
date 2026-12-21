// The fork's hooks in main-process-ready-foundation.ts, behind one import so that upstream file
// stays inside its line limit (SLRM-2138).
import type { ProfilePreferences } from '../persistence/loading-store/profile-preferences/profile-preferences'
import { installForkChatSurvive } from './chat-survive/chat-survive-setting'
import { installForkStartState } from './fork-start-state'
import { watchForkUsageRetention } from './usage-ledger/usage-ledger-service'
import { installForkVisualFallbackSettings } from './visual-image/visual-image-settings'
import { installForkWorktreePorts } from './worktree-ports/worktree-ports-service'
import { installForkGitHubOwnerAccounts } from './github-owner-accounts/github-owner-account-env'
import { installForkWorktreeSnapshots } from './worktree-snapshots/worktree-snapshot-service'
import { installForkTurnCheckpoints } from './turn-checkpoints/turn-checkpoint-live'
import { installForkPrBabysit } from './pr-babysit/pr-babysit-hooks'
import { installForkPrNudge } from './pr-nudge/pr-nudge-hooks'
import {
  installForkCommandGuards,
  type ForkCommandGuardsHostStore
} from './command-guards/command-guards-install'
import { installForkStablyCloudSource } from './stably-cloud/stably-cloud-source'
import { pinForkCloudProviderOnStart } from './stably-cloud/cloud-provider-pin'
import { installForkLinearTokenCommandSource } from './linear-token-command/linear-token-command-source'
import { installForkDevUpdateSource } from './dev-update/dev-update-feed'
import { installForkQuickTask } from './quick-task/quick-task-app'
import { installForkThirdPartyNoticesBridge } from './third-party-notices/third-party-notices-bridge'
import { installForkAdbCallShim } from './android-clipboard-person/adb-call-shim'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'

export { forkPostReadyAppName } from './app-name'

/**
 * Store-bound fork installs. Resolves once chat survive's first disk check is done (when it is on),
 * so the sessions restored after this never spawn ahead of it.
 */
export async function installForkReady(
  store: Pick<ProfilePreferences, 'getSettings' | 'onSettingsChanged' | 'updateSettings'> &
    ForkCommandGuardsHostStore
): Promise<void> {
  // BAD-1643, BAD-1645: gates read the Pause all switch, and stores their fork tables, from memory,
  // loaded before anything gated starts.
  await installForkStartState()
  // BAD-896: before the relay, connector and push services start; BAD-1956 pins an Orca sign-in first.
  pinForkCloudProviderOnStart(store)
  installForkStablyCloudSource(() => store.getSettings())
  // BAD-1387: before the first Linear call reads this host's connection.
  installForkLinearTokenCommandSource(() => store.getSettings())
  // BAD-905: before the first update check reads the channel.
  installForkDevUpdateSource(() => store.getSettings())
  // BAD-764: before any chat is restored, adopted or started.
  installForkCommandGuards(store)
  watchForkUsageRetention(store)
  installForkVisualFallbackSettings(store)
  installForkWorktreePorts(store)
  installForkGitHubOwnerAccounts(store) // BAD-1963
  installForkAdbCallShim(getAppEnvironment().getPath('userData')) // BAD-1997, before any terminal
  installForkWorktreeSnapshots(store)
  installForkTurnCheckpoints(store)
  installForkPrBabysit(store)
  installForkPrNudge(store)
  // SLRM-2428: the quick task box and its global shortcut.
  installForkQuickTask(store)
  // BAD-897: Settings > Blackfish > About opens the bundled third-party notices.
  installForkThirdPartyNoticesBridge()
  await installForkChatSurvive(store)
}
