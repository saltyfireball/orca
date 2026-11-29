// Fork BAD-1069: a paired server reports each shell command's end (OSC 133;D) as a fact on its event
// stream, whether or not a pane here has attached. A quick command can end before its mirrored pane
// attaches, and the pane's own bytes then never show the mark; watchers read the server's fact instead.
import { webTerminalMirroredTabId } from '@/runtime/hosted-terminals/placement/web-session-terminal-placement'
import type { TerminalSideEffectBatch } from '../../../../shared/terminal/output/terminal-side-effect-facts'

/** `tabId`: this window's id for the server's tab. */
export type HostTerminalCommandFinishedListener = (tabId: string, exitCode: number | null) => void

const listeners = new Set<HostTerminalCommandFinishedListener>()

export function watchHostTerminalCommandFinished(
  listener: HostTerminalCommandFinishedListener
): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Hook for the runtime client event bridge: one server batch of terminal facts. */
export function noteHostTerminalSideEffects(batch: TerminalSideEffectBatch): void {
  if (listeners.size === 0 || batch.replay || !batch.tabId) {
    return
  }
  const tabId = webTerminalMirroredTabId(batch.tabId)
  for (const fact of batch.facts) {
    if (fact.kind === 'command-finished') {
      for (const listener of listeners) {
        listener(tabId, fact.exitCode)
      }
    }
  }
}
