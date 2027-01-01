// The fork services that start once the runtime settles, in the desktop app and `orca serve`
// (`markStartupSettled` in `agent-launch-record-warmup.ts`) and in orcad
// (`core-runtime-activation.ts`). One call per upstream file keeps each hook one line.
import { forkHasRuntimeParts } from './runtime-parts'
import { forkReportDetachedChecks } from './attached-checks/attached-checks'
import { startForkLimitCarryOn } from './limit-resume/limit-carry-on-host'
import {
  startForkLimitResume,
  type LimitResumeServiceRuntime
} from './limit-resume/limit-resume-service'
import { startForkServerUpdate, type ForkServersRuntime } from './server-update/servers-live'
import {
  startForkWorktreePorts,
  type ForkWorktreePortsRuntime
} from './worktree-ports/worktree-ports-service'
import { startForkTurnCheckpoints } from './turn-checkpoints/turn-checkpoint-live'
import {
  installForkWorkspaceFolders,
  type ForkWorkspaceFolderRuntime
} from './workspace-folder/workspace-folder-path'
import { startForkAgentGuards } from './agent-guards/agent-guards-service'
import { startForkStateBackup } from './state-backup/state-backup-live'
import { startForkWakeLimit } from './wake-limit/wake-limit-live'
import {
  startForkCommandGuards,
  type ForkCommandGuardsRuntime
} from './command-guards/command-guards-live'
import { installForkOwnRemovalWorkerFacts } from './command-guards/command-guards-own-worker-live'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { startForkMainSync, type ForkMainSyncRuntime } from './main-sync/main-sync-live'
import { startForkChatHandoffOnLimit } from './chat-handoff/chat-handoff-on-limit'
import type { ChatHandoffRuntime } from './chat-handoff/chat-handoff-host'
import { startForkDigest, type ForkDigestRuntime } from './digest/digest-runtime'
import { startForkLetters } from './letters/letters-runner'
import type { ForkLettersRuntime } from './letters/letters-deps'
import { startForkGoalLoop } from './goal-loop/goal-live'
import type { GoalLoopRuntime } from './goal-loop/goal-service'
import {
  startForkProgramResume,
  type ForkProgramResumeRuntime
} from './program-resume/program-resume-live'
import {
  startForkWorktreeSnapshotPrune,
  type ForkSnapshotPruneRuntime
} from './worktree-snapshots/worktree-snapshot-prune'

export function startForkRuntimeSettleServices(
  runtime: LimitResumeServiceRuntime &
    ForkServersRuntime &
    ForkWorktreePortsRuntime &
    ForkMainSyncRuntime &
    ForkCommandGuardsRuntime &
    ForkWorkspaceFolderRuntime &
    ChatHandoffRuntime &
    ForkDigestRuntime &
    ForkLettersRuntime &
    GoalLoopRuntime &
    ForkSnapshotPruneRuntime &
    ForkProgramResumeRuntime
): void {
  // BAD-2160: a safety check an upstream merge cut off is logged and told to the owner.
  forkReportDetachedChecks(runtime, isOrcaRuntime(runtime))
  // SLRM-2309: park chats and terminal agents stopped on a usage limit, resume at the reset.
  startForkLimitResume(runtime)
  // BAD-1059: a worker stopped on a usage limit moves to an account with room, or waits for mail.
  if (isOrcaRuntime(runtime)) {
    startForkLimitCarryOn(runtime)
  }
  // SLRM-2310: settle this host's own update (the watchdog waits on it); auto-update servers.
  startForkServerUpdate(runtime)
  // SLRM-2383: release port blocks of workspaces gone while closed, then follow removals.
  void startForkWorktreePorts(runtime)
  // BAD-678: folder workspaces resolve to their folder for checkpoints and command guards.
  installForkWorkspaceFolders(runtime)
  // BAD-678: checkpoint workspace files at the end of each agent turn.
  startForkTurnCheckpoints()
  // SLRM-2385: warn and pause agents stuck in a failure loop or past their spend cap.
  startForkAgentGuards(runtime)
  // BAD-2210: hold webhooks, agent mail and waits that woke a chat too often with nobody there.
  if (isOrcaRuntime(runtime)) {
    startForkWakeLimit(runtime)
    // BAD-2358: one encrypted copy of Orca's own state a day, once a person picked a folder.
    startForkStateBackup(runtime)
  }
  // BAD-686: deny destructive shell commands of agents whose hook can block a call.
  startForkCommandGuards(runtime)
  // BAD-1031: ...and which open agents are a bot's own finished workers, here and on paired servers.
  if (isOrcaRuntime(runtime)) {
    installForkOwnRemovalWorkerFacts(runtime)
  }
  // SLRM-2384: fetch and fast-forward each local project's default branch, when on.
  startForkMainSync(runtime)
  // SLRM-2391: hand a chat parked on a usage limit to the other agent, when set to 'auto'.
  startForkChatHandoffOnLimit(runtime)
  // SLRM-2388: send the daily digest when forkDigest is on.
  startForkDigest(runtime)
  // SLRM-2389: deliver letters a restart left queued, and collect answers from paired servers.
  startForkLetters(runtime)
  // BAD-682: keep an agent going until its goal's check or judge passes, when a goal is set.
  startForkGoalLoop(runtime)
  // BAD-767: prune expired worktree snapshots on a timer, not only when another is taken.
  startForkWorktreeSnapshotPrune(runtime)
  // BAD-1230: offer a pane's OSC 7577 resume command after a restart lost its program.
  startForkProgramResume(runtime)
}

type SettleRuntime = Parameters<typeof startForkRuntimeSettleServices>[0]

/** The app's own runtime; false here leaves the two services above unstarted, which the first line of
 *  the start says (BAD-2160). */
export function isOrcaRuntime(
  runtime: SettleRuntime
): runtime is SettleRuntime & OrcaRuntimeService {
  return forkHasRuntimeParts(runtime, {
    orchestration: ['getOrchestrationDb', 'callOrchestrationWorkerServer']
  })
}
