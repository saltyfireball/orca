// Fork BAD-925: the Run button on an owner step. One click opens the terminal and runs the command once
// (a second click while it runs is ignored); the step then shows whether it finished and its exit status.
// Only the status travels back: no output is read or copied anywhere.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { BotStepLaunch } from './use-bot-step-terminal'
import {
  ORCA_TERMINAL_COMMAND_FINISHED_EVENT,
  type TerminalCommandFinishedEventDetail
} from '@/lib/terminal/output/terminal-command-finished-event'
import { watchHostTerminalCommandFinished } from '../host-terminal-command/host-terminal-command-finish'

/** `starting` while a paired server opens the terminal (BAD-1068); `running` until the shell reports the
 *  command's end, `remote` when that shell is on another computer; `unreadable` when the server named no
 *  tab here, so no end can be seen; then its exit code, or null when it gave none. */
export type BotStepRunStatus =
  | { state: 'starting' }
  | { state: 'running'; remote: boolean }
  | { state: 'unreadable' }
  | { state: 'finished'; exitCode: number | null }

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

export function useBotStepRun(): {
  status: BotStepRunStatus | null
  /** Plain sentence for a click that opened no terminal (BAD-944); cleared by the next click. */
  error: string | null
  /** Runs once per click; ignored while the last run has not finished. */
  start: (run: () => BotStepLaunch | Promise<BotStepLaunch>) => void
} {
  const [status, setStatus] = useState<BotStepRunStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const claimed = useRef(false)
  const tabId = useRef<string | null>(null)
  // BAD-1068: ends seen while a paired server was still answering, so a quick command's end is not lost.
  const earlyEnds = useRef<Map<string, number | null> | null>(null)
  const live = useRef(true)

  useEffect(() => {
    live.current = true
    const finished = (endedTabId: string, exitCode: number | null): void => {
      if (earlyEnds.current) {
        earlyEnds.current.set(endedTabId, exitCode)
        return
      }
      if (!tabId.current || endedTabId !== tabId.current) {
        return
      }
      tabId.current = null
      claimed.current = false
      setStatus({ state: 'finished', exitCode })
    }
    const onFinished = (event: Event): void => {
      const detail = (event as CustomEvent<TerminalCommandFinishedEventDetail>).detail
      if (detail?.tabId) {
        finished(detail.tabId, detail.exitCode)
      }
    }
    window.addEventListener(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, onFinished)
    // BAD-1069: the server's own record of the end, for a command done before its pane here attached.
    const unwatchHost = watchHostTerminalCommandFinished(finished)
    return () => {
      live.current = false
      window.removeEventListener(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, onFinished)
      unwatchHost()
    }
  }, [])

  const settle = useCallback((opened: BotStepLaunch): void => {
    const early = earlyEnds.current
    earlyEnds.current = null
    if (!live.current) {
      return
    }
    if ('error' in opened) {
      claimed.current = false
      setStatus(null)
      setError(opened.error)
      return
    }
    setError(null)
    if (opened.tabId === null) {
      claimed.current = false
      setStatus({ state: 'unreadable' })
      return
    }
    if (early?.has(opened.tabId)) {
      claimed.current = false
      setStatus({ state: 'finished', exitCode: early.get(opened.tabId) ?? null })
      return
    }
    tabId.current = opened.tabId
    setStatus({ state: 'running', remote: opened.remote === true })
  }, [])

  const start = useCallback(
    (run: () => BotStepLaunch | Promise<BotStepLaunch>): void => {
      // A ref, not state: two clicks in one frame both see the same render.
      if (claimed.current) {
        return
      }
      claimed.current = true
      const opened = run()
      if (!(opened instanceof Promise)) {
        settle(opened)
        return
      }
      earlyEnds.current = new Map()
      setError(null)
      setStatus({ state: 'starting' })
      void opened.then(settle, (failure: unknown) =>
        settle({ error: failure instanceof Error ? failure.message : String(failure) })
      )
    },
    [settle]
  )

  return { status, error, start }
}
