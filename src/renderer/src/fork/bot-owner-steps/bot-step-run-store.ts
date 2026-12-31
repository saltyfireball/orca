// Fork BAD-1068: each owner step's Run status, kept outside the item panel. Run brings the terminal
// forward, which closes the panel; the status and the watch for the command's end must outlive it, so
// going back to the item still reads "still running" or "exit N".
import { useAppStore } from '@/store'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  ORCA_TERMINAL_COMMAND_FINISHED_EVENT,
  type TerminalCommandFinishedEventDetail
} from '@/lib/terminal/output/terminal-command-finished-event'
import { watchHostTerminalCommandFinished } from '../host-terminal-command/host-terminal-command-finish'
import type { BotStepLaunch } from './use-bot-step-terminal'

/** `starting` while a paired server opens the terminal (BAD-1068); `running` until the shell reports the
 *  command's end, `remote` when that shell is on another computer; `unreadable` when no end can be seen
 *  (the server named no tab here, or the tab closed first); then its exit code, or null when it gave none. */
export type BotStepRunStatus =
  | { state: 'starting' }
  | { state: 'running'; remote: boolean }
  | { state: 'unreadable' }
  | { state: 'finished'; exitCode: number | null }

export type BotStepRunView = { status: BotStepRunStatus | null; error: string | null }

type Run = {
  view: BotStepRunView
  /** The run's terminal here; set while `running`. */
  tabId: string | null
  /** The tab was seen in a tab list, so its later absence means it closed. */
  seenTab: boolean
  /** Ends seen while a paired server was still answering, so a quick command's end is not lost. */
  earlyEnds: Map<string, number | null> | null
}

const IDLE: BotStepRunView = { status: null, error: null }
const runs = new Map<string, Run>()
const subscribers = new Set<() => void>()
let unwatch: (() => void) | null = null

function pending(run: Run): boolean {
  return run.view.status?.state === 'starting' || run.view.status?.state === 'running'
}

function update(key: string, run: Run, view: BotStepRunView): void {
  run.view = view
  if (!pending(run)) {
    run.tabId = null
    run.earlyEnds = null
  }
  runs.set(key, run)
  if ([...runs.values()].some(pending)) {
    watch()
  } else {
    unwatch?.()
    unwatch = null
  }
  for (const notify of subscribers) {
    notify()
  }
}

function finished(endedTabId: string, exitCode: number | null): void {
  for (const [key, run] of runs) {
    if (run.earlyEnds) {
      run.earlyEnds.set(endedTabId, exitCode)
    } else if (run.tabId === endedTabId) {
      update(key, run, { status: { state: 'finished', exitCode }, error: null })
    }
  }
}

function tabOpen(tabId: string): boolean {
  return Object.values(useAppStore.getState().tabsByWorktree).some((tabs) =>
    tabs.some((tab) => tab.id === tabId)
  )
}

function closedTabs(): void {
  for (const [key, run] of runs) {
    if (!run.tabId) {
      continue
    }
    if (tabOpen(run.tabId)) {
      run.seenTab = true
    } else if (run.seenTab) {
      update(key, run, { status: { state: 'unreadable' }, error: null })
    }
  }
}

// Listens only while some run waits for its end; the listeners belong to no component.
function watch(): void {
  if (unwatch) {
    return
  }
  const onFinished = (event: Event): void => {
    const detail = (event as CustomEvent<TerminalCommandFinishedEventDetail>).detail
    const pane = detail?.paneKey ? parsePaneKey(detail.paneKey) : null
    if (pane) {
      finished(pane.tabId, detail.exitCode)
    }
  }
  window.addEventListener(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, onFinished)
  // BAD-1069: the server's own record of the end, for a command done before its pane here attached.
  const unwatchHost = watchHostTerminalCommandFinished(finished)
  const unwatchTabs = useAppStore.subscribe((state, previous) => {
    if (state.tabsByWorktree !== previous.tabsByWorktree) {
      closedTabs()
    }
  })
  unwatch = () => {
    window.removeEventListener(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, onFinished)
    unwatchHost()
    unwatchTabs()
  }
}

function settle(key: string, run: Run, opened: BotStepLaunch): void {
  const early = run.earlyEnds
  run.earlyEnds = null
  if ('error' in opened) {
    update(key, run, { status: null, error: opened.error })
    return
  }
  if (opened.tabId === null) {
    update(key, run, { status: { state: 'unreadable' }, error: null })
    return
  }
  if (early?.has(opened.tabId)) {
    update(key, run, {
      status: { state: 'finished', exitCode: early.get(opened.tabId) ?? null },
      error: null
    })
    return
  }
  run.tabId = opened.tabId
  run.seenTab = tabOpen(opened.tabId)
  update(key, run, { status: { state: 'running', remote: opened.remote === true }, error: null })
}

export function botStepRunView(key: string): BotStepRunView {
  return runs.get(key)?.view ?? IDLE
}

export function subscribeBotStepRuns(notify: () => void): () => void {
  subscribers.add(notify)
  return () => subscribers.delete(notify)
}

/** Runs once per click; ignored while the step's last run has not finished. */
export function startBotStepRun(
  key: string,
  launch: () => BotStepLaunch | Promise<BotStepLaunch>
): void {
  const previous = runs.get(key)
  if (previous && pending(previous)) {
    return
  }
  const run: Run = { view: IDLE, tabId: null, seenTab: false, earlyEnds: null }
  // Claimed before launching: two clicks in one frame both see the same render.
  run.view = { status: { state: 'starting' }, error: null }
  runs.set(key, run)
  const opened = launch()
  if (!(opened instanceof Promise)) {
    settle(key, run, opened)
    return
  }
  run.earlyEnds = new Map()
  update(key, run, run.view)
  void opened.then(
    (value) => settle(key, run, value),
    (failure: unknown) =>
      settle(key, run, { error: failure instanceof Error ? failure.message : String(failure) })
  )
}
