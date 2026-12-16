// BAD-1825 (FORK.md "Pairing and device approval need a person", a pane an agent typed into): the
// process walk ends as a person at the shell of an Orca pane, so an agent that opened a plain pane
// with a command (`orca terminal create --command`) or submitted a line into one (`orca terminal
// send --enter`) had its owner command read as the person's. The host marks such a pane, here and
// not in the pane's environment, and the walk reads a command in it as the agent's until a person
// submits a line there (the window's keys, a phone, a paired window).
// BAD-1862: the mark is set where every pane start passes (the spawn commit, the runtime's writer and
// a tab the window is asked to open), from the RPC caller the dispatcher carries down, not by wrapping
// named methods.
// BAD-1870: a paired client's typing over the terminal stream is judged by the stream's caller, and
// any control key an agent sends may submit a line (Ctrl-O in bash and zsh); only a person's return
// or newline clears, and the notes of one pane apply in the order they were made.
// Keep electron out of this file: orcad loads it.
import { AsyncLocalStorage } from 'node:async_hooks'
import { listRegisteredPtys } from '../../memory/pty-registry'

const typedBy = new Map<string, string>()
const creates = new Set<Promise<unknown>>()
// An agent's create is awaited this long by a walk that ends at an unmarked pane.
const CREATE_WAIT_MS = 10_000
// Per pane, the last note made and the last one applied: a note judged late never undoes a later one.
const noted = new Map<string, number>()
const applied = new Map<string, number>()

function nextNote(ptyId: string): number {
  const seq = (noted.get(ptyId) ?? 0) + 1
  noted.set(ptyId, seq)
  return seq
}

function applyNote(ptyId: string, seq: number, by: string | null): void {
  if (seq <= (applied.get(ptyId) ?? 0)) {
    return
  }
  applied.set(ptyId, seq)
  if (by === null) {
    typedBy.delete(ptyId)
    return
  }
  const live = new Set(listRegisteredPtys().map((pty) => pty.ptyId))
  for (const map of [typedBy, noted, applied]) {
    for (const id of map.keys()) {
      if (!live.has(id) && id !== ptyId) {
        map.delete(id)
      }
    }
  }
  typedBy.set(ptyId, by)
}

/** Records that an agent (`by`, in words) typed a line into this pane, or started it with a command. */
export function forkMarkPaneAgentTyped(ptyId: string, by: string): void {
  applyNote(ptyId, nextNote(ptyId), by)
}

/** A person submitted a line in this pane: what runs there from now is theirs again. */
export function forkClearPaneAgentTyped(ptyId: string): void {
  applyNote(ptyId, nextNote(ptyId), null)
}

/** A line written under a judged caller: an agent's may-submit marks, a person's return clears.
 *  Judged later, applied in the order made. */
function noteByCaller(judge: () => Promise<string | null>, ptyId: string, data: string): void {
  if (!forkMaySubmitLine(data)) {
    return
  }
  const seq = nextNote(ptyId)
  const clears = forkSubmitsLine(data)
  void forkTrackAgentCreate(
    judge().then((by) => {
      if (by !== null || clears) {
        applyNote(ptyId, seq, by)
      }
    })
  ).catch(() => {})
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

function markIfAgent(judge: PaneStarterJudge, ptyId: string): void {
  const seq = nextNote(ptyId)
  void forkTrackAgentCreate(
    judge().then((by) => {
      if (by) {
        applyNote(ptyId, seq, by)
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
    markIfAgent(judge, ptyId)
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

/** The runtime writes `data` to a pane (`writePtyFromRuntimeController`) under an RPC call: a line
 *  an agent may submit (the tmux shim's send-keys, a paired client's stream input) marks the pane,
 *  and a person's return (a phone, a paired window) clears it. */
export function forkNoteRuntimePaneWrite(ptyId: string, inputKind: string, data: string): void {
  const judge = starter.getStore()
  if (judge && inputKind !== 'query-reply') {
    noteByCaller(judge, ptyId, data)
  }
}

/** Tests only: how many agent creates with a command are in flight. */
export function forkAgentCreatesInFlight(): number {
  return creates.size
}

/** Whether `data` written to a terminal surely submits a line (a person's, which clears a mark). */
export function forkSubmitsLine(data: string | undefined, enter?: boolean): boolean {
  return enter === true || (data !== undefined && /[\r\n]/.test(data))
}

/** Whether `data` may submit a line (an agent's, which marks): any control key but tab, since a
 *  shell can bind one to accept the line (Ctrl-O runs it in bash and zsh, Esc-a holds it in zsh). */
export function forkMaySubmitLine(data: string | undefined, enter?: boolean): boolean {
  // oxlint-disable-next-line no-control-regex -- control keys are what is matched.
  return enter === true || (data !== undefined && /[\x00-\x08\x0a-\x1f]/.test(data))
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
