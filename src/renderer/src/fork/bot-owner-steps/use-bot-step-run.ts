// Fork BAD-925: the Run button on an owner step. One click opens the terminal and runs the command once
// (a second click while it runs is ignored); the step then shows whether it finished and its exit status.
// Only the status travels back: no output is read or copied anywhere.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { BotStepLaunch } from './use-bot-step-terminal'
import {
  ORCA_TERMINAL_COMMAND_FINISHED_EVENT,
  type TerminalCommandFinishedEventDetail
} from '@/lib/terminal/output/terminal-command-finished-event'

/** `running` until the shell reports the command's end; then its exit code, or null when it gave none. */
export type BotStepRunStatus = { state: 'running' } | { state: 'finished'; exitCode: number | null }

export function botStepRunStatusLabel(status: BotStepRunStatus): string {
  if (status.state === 'running') {
    return 'still running'
  }
  return status.exitCode === null ? 'ran' : `exit ${status.exitCode}`
}

export function useBotStepRun(): {
  status: BotStepRunStatus | null
  /** Plain sentence for a click that opened no terminal (BAD-944); cleared by the next click. */
  error: string | null
  /** Runs once per click; ignored while the last run has not finished. */
  start: (run: () => BotStepLaunch) => void
} {
  const [status, setStatus] = useState<BotStepRunStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const claimed = useRef(false)
  const tabId = useRef<string | null>(null)

  useEffect(() => {
    const onFinished = (event: Event): void => {
      const detail = (event as CustomEvent<TerminalCommandFinishedEventDetail>).detail
      if (!tabId.current || detail?.tabId !== tabId.current) {
        return
      }
      tabId.current = null
      claimed.current = false
      setStatus({ state: 'finished', exitCode: detail.exitCode })
    }
    window.addEventListener(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, onFinished)
    return () => window.removeEventListener(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, onFinished)
  }, [])

  const start = useCallback((run: () => BotStepLaunch): void => {
    // A ref, not state: two clicks in one frame both see the same render.
    if (claimed.current) {
      return
    }
    claimed.current = true
    const opened = run()
    if ('error' in opened) {
      claimed.current = false
      setStatus(null)
      setError(opened.error)
      return
    }
    setError(null)
    tabId.current = opened.tabId
    setStatus({ state: 'running' })
  }, [])

  return { status, error, start }
}
