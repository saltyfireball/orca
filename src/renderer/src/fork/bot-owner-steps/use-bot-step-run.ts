// Fork BAD-925: the Run button on an owner step. One click opens the terminal and runs the command once
// (a second click while it runs is ignored); the step then shows whether it finished and its exit status.
// Only the status travels back: no output is read or copied anywhere. BAD-1068: the status lives in
// bot-step-run-store.ts, so it survives the item panel closing when Run brings the terminal forward.
import { useCallback, useSyncExternalStore } from 'react'
import type { BotStepLaunch } from './use-bot-step-terminal'
import {
  botStepRunView,
  startBotStepRun,
  subscribeBotStepRuns,
  type BotStepRunStatus
} from './bot-step-run-store'

export type { BotStepRunStatus } from './bot-step-run-store'

export function botStepRunStatusLabel(status: BotStepRunStatus): string {
  switch (status.state) {
    case 'starting':
      return 'opening the terminal on that computer'
    case 'running':
      return status.remote
        ? "still running (the exit status shows here once that computer's shell reports it)"
        : 'still running'
    case 'unreadable':
      return "sent; this computer can't read its exit status, so check the terminal"
    case 'finished':
      return status.exitCode === null ? 'ran' : `exit ${status.exitCode}`
  }
}

/** `runKey` names the item, step and computer, so the same step reads its run back after a remount. */
export function useBotStepRun(runKey: string): {
  status: BotStepRunStatus | null
  /** Plain sentence for a click that opened no terminal (BAD-944); cleared by the next click. */
  error: string | null
  /** Runs once per click; ignored while the last run has not finished. */
  start: (run: () => BotStepLaunch | Promise<BotStepLaunch>) => void
} {
  const view = useSyncExternalStore(subscribeBotStepRuns, () => botStepRunView(runKey))
  const start = useCallback(
    (run: () => BotStepLaunch | Promise<BotStepLaunch>): void => startBotStepRun(runKey, run),
    [runKey]
  )
  return { status: view.status, error: view.error, start }
}
