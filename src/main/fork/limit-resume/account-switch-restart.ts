// The fork's rules in front of upstream's automatic pane move (BAD-1670, FORK.md "Limit resume").
// With automatic account switching on, upstream restarts a local terminal agent that ended on a usage
// limit on the next account with a continue prompt (`AutomaticPaneMover.movePane`); since v1.4.313
// the idle terminals of a spent account are no longer moved after a switch. Before each restart
// this gate asks:
// - Pause all: held, one per pane, and at resume-all restarted once when limit resume for terminals
//   is on (`forkLimitResume` and `forkLimitResumeTerminals`), else left for the owner.
// - A pane an agent guard paused (loop or spend cap) is not restarted: a person resumes it.
// - An account the owner paused (BAD-1585, upstream's `pausedAccounts`) is never the target.
// - The continue prompt goes only while the pane's streak of automatic continues is under
//   `forkLimitResumeMaxTries` (stock's cap at most); a turn that ends without a limit ends it.
import type { AutomaticSwitchProvider } from '../../providers/accounts/automatic-switch-adapter'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import {
  readLimitResumeSettings,
  type LimitResumeSettingsSource
} from '../../../shared/fork/limit-resume'
import { readPausedAccountIds, type PausedAccounts } from '../../../shared/settings/paused-accounts'
import { USAGE_LIMIT_CONTINUE_CHAIN_LIMIT } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { isForkAgentGuardHeld } from '../agent-guards/agent-guards-holds'
import { forkPauseAllHoldsAccountSwitchRestart } from '../pause-all/pause-all-account-switch-restart'
import { forkPauseAllRefusal } from '../pause-all/pause-all-state'

export type ForkPaneMoveGateInput = {
  provider: AutomaticSwitchProvider
  paneKey: string
  targetAccount: string | null
  continueAfterLimit: boolean
  /** A person picked this agent to continue (upstream's v1.4.320 offer), so tries used do not count. */
  selected?: boolean
  /** Asks upstream's mover again for this pane (its own checks run again). */
  retry: () => void
}

export type ForkPaneMoveGateAnswer =
  | { restart: false; reason: 'pause-all' | 'agent-guard' | 'paused-account' }
  | { restart: true; continueAfterLimit: boolean }

export type ForkPaneMoveGate = (input: ForkPaneMoveGateInput) => ForkPaneMoveGateAnswer

type GateSettings = (LimitResumeSettingsSource & { pausedAccounts?: PausedAccounts }) | null

/** Automatic continues given in a row per pane key, by this gate. */
const streaks = new Map<string, number>()

function isPausedTarget(
  settings: GateSettings,
  provider: AutomaticSwitchProvider,
  target: string | null
): boolean {
  if (provider !== 'claude' && provider !== 'codex' && provider !== 'antigravity') {
    return false
  }
  const paused = readPausedAccountIds(settings ?? {}, provider)
  if (target !== null) {
    return paused.has(target)
  }
  // System default spends the login it holds; its usage key stands for it (BAD-1585).
  return provider !== 'antigravity' && paused.has(HOST_SYSTEM_DEFAULT_USAGE_IDS[provider])
}

/** Hook: `runtime-structured-agent-host.ts` hands this to upstream's `AutomaticPaneMover`. */
export function forkAutomaticPaneMoveGate(settings: () => GateSettings): ForkPaneMoveGate {
  return (input) => {
    const { provider, paneKey, targetAccount, retry } = input
    const release = () => {
      const limitResume = readLimitResumeSettings(settings())
      if (limitResume.enabled && limitResume.terminals) {
        retry()
        return
      }
      console.info('[fork-limit-resume] a held account-switch restart is left for the owner', {
        paneKey
      })
    }
    if (forkPauseAllHoldsAccountSwitchRestart(paneKey, release)) {
      return { restart: false, reason: 'pause-all' }
    }
    if (isForkAgentGuardHeld(paneKey)) {
      console.info('[fork-limit-resume] an agent guard holds the pane: no account-switch restart', {
        paneKey
      })
      return { restart: false, reason: 'agent-guard' }
    }
    if (isPausedTarget(settings(), provider, targetAccount)) {
      console.info('[fork-limit-resume] no account-switch restart onto a paused account', {
        paneKey,
        provider
      })
      return { restart: false, reason: 'paused-account' }
    }
    if (!input.continueAfterLimit) {
      return { restart: true, continueAfterLimit: false }
    }
    if (input.selected) {
      return { restart: true, continueAfterLimit: true }
    }
    const max = Math.min(
      readLimitResumeSettings(settings()).maxTries,
      USAGE_LIMIT_CONTINUE_CHAIN_LIMIT
    )
    const given = streaks.get(paneKey) ?? 0
    if (given >= max) {
      console.info('[fork-limit-resume] account-switch restart without a continue: tries used', {
        paneKey,
        given
      })
      return { restart: true, continueAfterLimit: false }
    }
    streaks.set(paneKey, given + 1)
    return { restart: true, continueAfterLimit: true }
  }
}

/** Hook (BAD-2108): `antigravity-limited-terminal-move.ts` asks before it restarts, without a Continue,
 *  a limited terminal its recovery left behind. One the gate above held is restarted by resume-all or
 *  resumed by a person; a plain restart here would drop the Continue it still owes. */
export function forkHoldsLeftBehindRestart(paneKey: string | undefined): boolean {
  return paneKey !== undefined && (forkPauseAllRefusal() !== null || isForkAgentGuardHeld(paneKey))
}

/** Hook: `terminal-usage-limit.ts` calls this for a terminal turn that ended without a limit. */
export function forkAccountSwitchStreakEnd(paneKey: string): void {
  streaks.delete(paneKey)
}

/** A terminal turn that ended without a usage limit ends its pane's switch streak. */
export function forkAccountSwitchStreakEndOn(endedWithoutLimit: boolean, paneKey: string): void {
  if (endedWithoutLimit) {
    forkAccountSwitchStreakEnd(paneKey)
  }
}

/** Tests: forget the streaks, as a restart does. */
export function resetForkAccountSwitchStreaksForTests(): void {
  streaks.clear()
}
