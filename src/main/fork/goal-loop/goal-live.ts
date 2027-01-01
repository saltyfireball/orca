// Goal loop (BAD-682, FORK.md "Goal loop"): the service wired to this process: the live readers
// (agents, ledger, check runner, judge, send), the timer and the Decision inbox source.
// `goalLoopService` is created on first use because the RPC may arrive before start-up.
// Keep electron out of this file.
import type { ForkGlobalSettings } from '../../../shared/fork/fork-global-settings'
import type { ForkWaitingGoal } from '../../../shared/fork/goal-loop-wire'
import { readWorkspaceReviewPR } from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import {
  GOAL_CHECK_WAITING_EXIT,
  goalStopTitle,
  readGoalLoopSettings,
  type ForkGoalLoopSettings,
  type GoalLoopSettings
} from '../../../shared/fork/goal-loop'
import { readIdleRecoverySettings } from '../../../shared/fork/idle-recovery-settings'
import { agentGuardSpendOf } from '../agent-guards/agent-guards-scopes'
import { readAgentGuardRows } from '../agent-guards/agent-guards-host'
import { localCheckRunner, runDoneCheck } from '../completion-contract/check-runner'
import { startForkBackoffTimer } from '../fork-backoff-timer'
import { readIdleRecoveryEndingWith } from '../idle-recovery/idle-recovery-ending'
import {
  liveIdleRecoveryHost,
  setIdleRecoveryRuntime,
  type IdleRecoveryHost
} from '../idle-recovery/idle-recovery-host'
import type { IdleRecoveryCandidate } from '../idle-recovery/idle-recovery-types'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readChatJournalTailSettled } from '../chat-journal-tail'
import { listIdleRecoveryCandidatesWith } from '../idle-recovery/idle-recovery-candidates'
import { setIdleRecoveryTerminalRuntime } from '../idle-recovery/idle-recovery-ports'
import {
  notifyForkInboxSourceChanged,
  registerForkInboxSource
} from '../idle-recovery/idle-recovery-sources'
import {
  createGoalService,
  GOAL_LOOP_IDLE_SWEEP_MS,
  GOAL_LOOP_SWEEP_MS,
  type GoalLoopRuntime,
  type GoalService,
  type GoalServiceDeps
} from './goal-service'
import { prWatchWorkspaceSources } from '../../runtime/agent-session/lifecycle/pr-watch-workspace-sources'
import {
  addPRRefreshOutcomeObserver,
  schedulePRWatchRead
} from '../../github/pull-requests/refresh/pr-refresh-coordinator'
import { workspaceFingerprint } from './goal-fingerprint'
import { createGoalPullRequests } from './goal-pull-request'
import { runGoalJudge } from './goal-judge'
import { sendGoalText } from './goal-send'
import { setForkGoalBudgetWatch } from './goal-budget-watch'
import { goalLoopPath, readGoals, writeGoals } from './goal-store'
import { setForkGoalCloseListener } from './goal-close-notes'
import { setForkGoalStopListener } from './goal-stop'
import { goalWorkerFinished } from './goal-worker-finished'

/** BAD-2140: a judge reads a sleeping chat's last words from its saved journal; no process starts. */
function endingHost(candidate: IdleRecoveryCandidate): IdleRecoveryHost {
  const live = liveIdleRecoveryHost()
  const chats = getStructuredAgentSessionHost()
  return candidate.asleep && chats
    ? { ...live, chatJournal: async (id) => (await readChatJournalTailSettled(chats, id)).items }
    : live
}

/** BAD-2121: the pull request of a goal's workspace, from the stock reads and Orca's cache. */
const pullRequests = createGoalPullRequests({
  now: Date.now,
  checkout: async (worktreeId) => {
    const runtime = liveRuntime
    if (!runtime) {
      return null
    }
    const store = runtime.parts.host.requireStore()
    const target = await runtime.parts.commands.resolveRuntimeFileTarget(`id:${worktreeId}`)
    const workspace = await prWatchWorkspaceSources({
      resolveRuntimeFileTarget: async () => target,
      store: () => runtime.parts.host.requireStore()
    }).resolveWorkspace(worktreeId)
    if (!workspace || workspace === 'not-git') {
      return null
    }
    const cached = readWorkspaceReviewPR(
      target.worktree,
      store.getRepo(workspace.repoId),
      store.getGitHubCache().pr
    )
    return { workspace, cached }
  },
  git: async ({ checkoutPath, wslDistro }, args) => {
    const { gitExecFileAsync } = await import('../../git/command-runner/git-exec-file')
    const wsl = wslDistro ? { wslDistro } : {}
    return (await gitExecFileAsync(args, { cwd: checkoutPath, ...wsl })).stdout
  },
  read: (job, candidate) => schedulePRWatchRead(job, candidate, Date.now())
})
let observingReads = false

let service: GoalService | null = null
let stopTimer: (() => void) | null = null
let liveRuntime: GoalLoopRuntime | null = null

function liveSettings(): GoalLoopSettings {
  const store = liveRuntime?.parts.host.requireStore()
  return readGoalLoopSettings(store?.getSettings() as ForkGoalLoopSettings | undefined)
}

function liveDeps(runtime: GoalLoopRuntime): GoalServiceDeps {
  let path: string | null = null
  const statePath = async (): Promise<string> => {
    if (!path) {
      const { getProfileUserDataPath } = await import('../../orca-profiles/profile-storage-paths')
      path = goalLoopPath(getProfileUserDataPath())
    }
    return path
  }
  return {
    now: Date.now,
    settings: liveSettings,
    loadGoals: async () => readGoals(await statePath()),
    saveGoals: async (goals) => writeGoals(await statePath(), goals),
    candidates: async (idleSeconds, alsoAsleep, askedAt) => {
      setIdleRecoveryRuntime(runtime)
      const base = readIdleRecoverySettings(
        runtime.parts.host.requireStore().getSettings() as ForkGlobalSettings
      )
      return listIdleRecoveryCandidatesWith(
        liveIdleRecoveryHost(),
        // Idle recovery's own mode and pauses do not apply: this loop reads only its goals.
        { ...base, mode: 'inbox', idleSeconds, workers: 'include', paused: [] },
        Date.now(),
        alsoAsleep,
        askedAt
      )
    },
    personSentAt: (id) => {
      const chats = getStructuredAgentSessionHost()
      // A chat not opened since this start has the time only in its record.
      return (
        chats?.readStatusSummary(id)?.personSentAt ??
        chats?.deps.store.getConversation(id)?.lastTurn?.personSentAt
      )
    },
    liveAgents: async () => {
      const rows = await readAgentGuardRows(runtime)
      return [
        ...rows.chats.map((chat) => ({
          id: chat.sessionId,
          kind: 'chat' as const,
          agent: chat.agent,
          title: chat.title,
          worktreeId: chat.worktreeId
        })),
        ...[...rows.terminals].map(([paneKey, title]) => ({
          id: paneKey,
          kind: 'terminal' as const,
          agent: '',
          title,
          worktreeId: null
        }))
      ]
    },
    // Desktop and `orca serve` finish it once restored terminals are placed; orcad starts this loop after.
    restored: () => !runtime.parts.orchestration.startupWorkerAuthority.isPending(),
    workerFinished: (id) =>
      goalWorkerFinished(runtime.parts.orchestration.getExistingOrchestrationDb(), id),
    fingerprint: workspaceFingerprint,
    agentOutput: async (candidate) =>
      (await readIdleRecoveryEndingWith(endingHost(candidate), candidate))?.lastAssistantMessage ??
      null,
    spentTotalUsd: (id) => agentGuardSpendOf(id).totalUsd,
    spendUncounted: (id) => agentGuardSpendOf(id).uncounted === true,
    spendPartial: (id) => agentGuardSpendOf(id).partial === true,
    send: (candidate, text) => sendGoalText(candidate, text),
    runCheck: async (cwd, command, settings) => {
      const target = { cwd, connectionId: null }
      const result = await runDoneCheck(localCheckRunner, target, command, {
        timeoutMs: settings.timeoutMs,
        outputLines: settings.outputLines
      })
      return {
        ok: result.ok,
        waiting: result.exitCode === GOAL_CHECK_WAITING_EXIT,
        output: result.timedOut
          ? `The check timed out.\n${result.output}`
          : result.exitCode === null && !result.output
            ? 'The check could not be run.'
            : result.output
      }
    },
    judge: (command, criteria, agentOutput, settings) =>
      runGoalJudge(command, criteria, agentOutput, settings),
    pullRequest: pullRequests.waitsFor,
    notifyStopped: (goal) => {
      void import('../idle-recovery/idle-recovery-notify').then(({ sendForkNotifyTargets }) => {
        const targets = readIdleRecoverySettings(
          liveRuntime?.parts.host.requireStore().getSettings() as ForkGlobalSettings
        )
        const title = `${goalStopTitle(goal.stop?.reason ?? 'met')}: ${goal.title || goal.agent}`
        void sendForkNotifyTargets({
          logTag: 'goal-loop',
          desktop: targets.notifyDesktop
            ? { title: title.slice(0, 200), body: goal.stop?.text ?? '' }
            : null,
          webhookUrl: targets.notifyWebhookUrl,
          command: targets.notifyCommand,
          payload: () =>
            JSON.stringify({
              event: 'goal-loop-stopped',
              id: goal.id,
              reason: goal.stop?.reason,
              text: goal.stop?.text,
              rounds: goal.rounds
            })
        })
      })
    },
    changed: () => {
      notifyForkInboxSourceChanged()
      void publishWaiting()
    }
  }
}

const waitListeners = new Set<(goals: ForkWaitingGoal[]) => void>()

async function publishWaiting(): Promise<void> {
  if (service && waitListeners.size > 0) {
    const goals = await service.waitingGoals()
    waitListeners.forEach((listener) => listener(goals))
  }
}

/** BAD-2121: the goals of this process that wait now, for the desktop window's marks. */
export async function forkWaitingGoals(): Promise<ForkWaitingGoal[]> {
  return service ? service.waitingGoals() : []
}

export function onForkWaitingGoalsChanged(listener: (goals: ForkWaitingGoal[]) => void): void {
  waitListeners.add(listener)
}

/** The service for this process; created on first use (the RPC may arrive before start-up). */
export function goalLoopService(runtime?: GoalLoopRuntime): GoalService {
  if (runtime) {
    liveRuntime = runtime
  }
  if (!service) {
    if (!liveRuntime) {
      throw new Error('The goal loop is not running on this host yet.')
    }
    service = createGoalService(liveDeps(liveRuntime))
  }
  return service
}

function arm(): void {
  stopTimer?.()
  stopTimer = startForkBackoffTimer({
    run: () => goalLoopService().sweep(),
    baseMs: GOAL_LOOP_SWEEP_MS,
    maxMs: GOAL_LOOP_IDLE_SWEEP_MS,
    onError: (error) => console.warn('[fork goal loop] sweep failed', error)
  })
}

/** Starts the loop's timer once the runtime settles. With no goal set it reads nothing. */
export function startForkGoalLoop(runtime: GoalLoopRuntime): void {
  const live = goalLoopService(runtime)
  setForkGoalBudgetWatch(() => live.watchesSpend())
  void live.warm().catch((error: unknown) => console.warn('[fork goal loop] could not load', error))
  setForkGoalCloseListener((ids) => {
    void live.noteClosed(ids).catch((error: unknown) => {
      console.warn('[fork goal loop] could not note a close', error)
    })
  })
  setForkGoalStopListener((id, at) => {
    void live.noteStopped(id, at).catch((error: unknown) => {
      console.warn('[fork goal loop] could not note a stop', error)
    })
  })
  if (!observingReads) {
    observingReads = true
    addPRRefreshOutcomeObserver(pullRequests.observe)
  }
  setIdleRecoveryTerminalRuntime(() => liveRuntime)
  registerForkInboxSource({
    id: 'goal',
    items: () => live.inboxItems(),
    answer: async () => null,
    dismiss: (chatId) => live.dismiss(chatId)
  })
  arm()
}

/** A goal was set: the next sweep comes soon instead of after the backed-off wait. */
export function rearmForkGoalLoop(): void {
  if (stopTimer) {
    arm()
  }
}
