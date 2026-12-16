// BAD-1825 (FORK.md "Pairing and device approval need a person", a pane an agent typed into): the
// process walk ends as a person at the shell of an Orca pane, so an agent that opened a plain pane
// with a command (`orca terminal create --command`) or submitted a line into one (`orca terminal
// send --enter`) had its owner command read as the person's. The host marks such a pane, here and
// not in the pane's environment, and the walk reads a command in it as the agent's until a person
// submits a line there (the window's keys, a phone, a paired window).
// BAD-1862: the mark is set where every pane start passes (the spawn commit, the runtime's writer and
// a tab the window is asked to open), from the RPC caller the dispatcher carries down, not by wrapping
// named methods.
// Keep electron out of this file: orcad loads it.
import { AsyncLocalStorage } from 'node:async_hooks'
import { listRegisteredPtys } from '../../memory/pty-registry'

const typedBy = new Map<string, string>()
const creates = new Set<Promise<unknown>>()
// An agent's create is awaited this long by a walk that ends at an unmarked pane.
const CREATE_WAIT_MS = 10_000

/** Records that an agent (`by`, in words) typed a line into this pane, or started it with a command. */
export function forkMarkPaneAgentTyped(ptyId: string, by: string): void {
  const live = new Set(listRegisteredPtys().map((pty) => pty.ptyId))
  for (const id of typedBy.keys()) {
    if (!live.has(id)) {
      typedBy.delete(id)
    }
  }
  typedBy.set(ptyId, by)
}

/** A person submitted a line in this pane: what runs there from now is theirs again. */
export function forkClearPaneAgentTyped(ptyId: string): void {
  typedBy.delete(ptyId)
}

/** The window's own keys: a line a person submits (`driving` input with a return) clears the mark.
 *  Startup commands (`launch`) and a program's query replies are not a person's line. */
export function forkNoteRendererPaneInput(ptyId: string, inputKind: string, data: string): void {
  if (inputKind === 'driving' && forkSubmitsLine(data)) {
    forkClearPaneAgentTyped(ptyId)
  }
}

/** Who the RPC caller is, in words when an agent; null for a person. Memoized per call. */
export type PaneStarterJudge = () => Promise<string | null>

const starter = new AsyncLocalStorage<PaneStarterJudge>()

/** Runs an RPC handler with its caller carried down to the pane starts it causes (the dispatcher). */
export function forkRunAsPaneStarter<T>(judge: PaneStarterJudge, run: () => T): T {
  return starter.run(judge, run)
}

/** The caller judge of the RPC call this code runs under; null outside any. */
export function forkPaneStarterJudge(): PaneStarterJudge | null {
  return starter.getStore() ?? null
}

function markIfAgent(judge: PaneStarterJudge, ptyIds: () => string[]): void {
  void forkTrackAgentCreate(
    judge().then((by) => {
      if (by) {
        for (const ptyId of ptyIds()) {
          forkMarkPaneAgentTyped(ptyId, by)
        }
      }
    })
  ).catch(() => {})
}

// Tabs an agent asked the window to open, whose pane the window spawns outside the call (paneKey
// tabId:leafId), kept this long for the spawn to arrive.
const AGENT_TAB_MS = 15_000
const agentTabs = new Map<string, { by: string; until: number }>()

function tabOf(paneKey: string | null | undefined): string | null {
  const at = paneKey ? paneKey.indexOf(':') : -1
  return at > 0 ? paneKey!.slice(0, at) : null
}

/** A pane was spawned (`publishCommittedPtySpawn`). A new process started under an agent's RPC call,
 *  or in a tab an agent asked the window to open, is the agent's, command or not: its shell runs
 *  startup files an agent can write. A reattach starts nothing. */
export function forkNotePaneSpawned(
  ptyId: string,
  paneKey: string | null,
  reattach: boolean
): void {
  if (reattach) {
    return
  }
  const judge = starter.getStore()
  if (judge) {
    markIfAgent(judge, () => [ptyId])
    return
  }
  const tab = tabOf(paneKey)
  const held = tab ? agentTabs.get(tab) : undefined
  if (tab && held) {
    agentTabs.delete(tab)
    if (held.until >= Date.now()) {
      forkMarkPaneAgentTyped(ptyId, held.by)
    }
  }
}

/** The window opened tab `tabId` at the request of the RPC call this runs under; its pane is
 *  spawned by the window, outside the call. */
export function forkNoteWindowTabCreated(tabId: string): void {
  const judge = starter.getStore()
  if (!judge) {
    return
  }
  void forkTrackAgentCreate(
    judge().then((by) => {
      if (!by) {
        return
      }
      const now = Date.now()
      for (const [tab, held] of agentTabs) {
        if (held.until < now) {
          agentTabs.delete(tab)
        }
      }
      const spawned = listRegisteredPtys().filter((pty) => tabOf(pty.paneKey) === tabId)
      for (const pty of spawned) {
        forkMarkPaneAgentTyped(pty.ptyId, by)
      }
      if (spawned.length === 0) {
        agentTabs.set(tabId, { by, until: now + AGENT_TAB_MS })
      }
    })
  ).catch(() => {})
}

/** The runtime writes `data` to a pane (`writePtyFromRuntimeController`): a line submitted under an
 *  agent's RPC call (the tmux shim's send-keys, a launch draft) marks the pane. */
export function forkNoteRuntimePaneWrite(ptyId: string, inputKind: string, data: string): void {
  const judge = starter.getStore()
  if (judge && inputKind !== 'query-reply' && forkSubmitsLine(data)) {
    markIfAgent(judge, () => [ptyId])
  }
}

/** Tests only: how many agent creates with a command are in flight. */
export function forkAgentCreatesInFlight(): number {
  return creates.size
}

/** Whether `data` written to a terminal submits a line. */
export function forkSubmitsLine(data: string | undefined, enter?: boolean): boolean {
  return enter === true || (data !== undefined && /[\r\n]/.test(data))
}

/** An agent's create with a command runs `run`; a walk that ends at a pane waits for it to be marked. */
export async function forkTrackAgentCreate<T>(run: Promise<T>): Promise<T> {
  creates.add(run)
  try {
    return await run
  } finally {
    creates.delete(run)
  }
}

/** Who typed what runs in this pane, when an agent did; null when it is a person's. */
export async function forkPaneAgentTyped(ptyId: string): Promise<string | null> {
  if (!typedBy.has(ptyId) && creates.size > 0) {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      Promise.allSettled(creates),
      new Promise((resolve) => {
        timer = setTimeout(resolve, CREATE_WAIT_MS)
      })
    ])
    clearTimeout(timer)
  }
  return typedBy.get(ptyId) ?? null
}
