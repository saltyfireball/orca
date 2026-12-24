// BAD-1862 (FORK.md "Pairing and device approval need a person", a pane an agent typed into): the RPC
// caller the dispatcher carries down to the pane starts it causes, and where a tab the window was
// asked to open is reported. No imports beyond node: runtime-desktop-surface.ts reaches this file,
// and it sits in the CLI's type-check graph (config/tsconfig.cli.json), which must not pull the
// terminal registry and the rest of the host in. terminal-agent-typed.ts registers the note.
// Keep electron out of this file: orcad loads it.
import { AsyncLocalStorage } from 'node:async_hooks'

/** Who the RPC caller is, in words when an agent; null for a person. Memoized per call. `chat` is set
 *  once it has answered an agent (BAD-2107): the chat of this host the agent is, null when it is none,
 *  absent when that is not known. */
export type PaneStarterJudge = (() => Promise<string | null>) & { chat?: string | null }

const starter = new AsyncLocalStorage<PaneStarterJudge>()

/** Runs an RPC handler with its caller carried down to the pane starts it causes (the dispatcher). */
export function forkRunAsPaneStarter<T>(judge: PaneStarterJudge, run: () => T): T {
  return starter.run(judge, run)
}

/** The caller judge of the RPC call this code runs under; null outside any. */
export function forkPaneStarterJudge(): PaneStarterJudge | null {
  return starter.getStore() ?? null
}

let windowTabCreated: ((tabId: string) => void) | null = null

/** terminal-agent-typed.ts, when it loads (with the dispatcher, before any call). */
export function forkSetWindowTabCreatedNote(note: (tabId: string) => void): void {
  windowTabCreated = note
}

/** The window opened tab `tabId` at the request of the RPC call this runs under. */
export function forkWindowTabCreated(tabId: string): void {
  windowTabCreated?.(tabId)
}
