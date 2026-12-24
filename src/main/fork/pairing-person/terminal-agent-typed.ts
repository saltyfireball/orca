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
// BAD-1871: the mark lasts as long as what the agent started there: a person's line keeps the
// processes already running below the shell as the agent's (held), and marks and held processes are
// kept in the data folder and restored when a surviving pane is registered after a restart.
// BAD-1871 (macOS live check): the pane's own shell is never held (on macOS the registered process is
// /usr/bin/login and the shell its child), nor what ran below it before the agent's mark; a record
// kept by a build that held the shell is cleaned when restored.
// BAD-2107: a mark also keeps which chat the agent is (null: none), so the session caller check can
// tell a chat's own terminal from another agent's.
// Keep electron out of this file: orcad loads it.
import { listRegisteredPtys } from '../../memory/pty-registry'
import {
  forkPaneStarterJudge,
  forkRunAsPaneStarter,
  forkSetWindowTabCreatedNote,
  type PaneStarterJudge
} from './pane-starter-context'
import {
  forkLoadPaneMarks,
  forkSavePaneMarks,
  type PaneMarkRecord,
  type PaneMarkRecords
} from './pane-agent-marks-file'
import {
  forkHeldProcessRuns,
  forkHeldOutsideShell,
  forkProcessesBelow,
  forkProcessRunsNow,
  type HeldProcess
} from './pane-process-snapshot'

/** Which agent, the chat it is (null: none; absent: not known), and since when (epoch ms; 0 for a
 *  pane an agent started, all of which is its). */
type PaneMark = { by: string; chat?: string | null; since: number }
const typedBy = new Map<string, PaneMark>()
const creates = new Set<Promise<unknown>>()
// An agent's create is awaited this long by a walk that ends at an unmarked pane.
const CREATE_WAIT_MS = 10_000
// Per pane, the last note made and the last one applied: a note judged late never undoes a later one.
const noted = new Map<string, number>()
const applied = new Map<string, number>()
// What an agent left running below a pane's shell when a person's line cleared its mark.
const held = new Map<string, NonNullable<PaneMarkRecord['held']>>()
// Kept marks of surviving panes not registered yet; written back with the rest.
let deferred: PaneMarkRecords = {}

function persist(): void {
  const records: PaneMarkRecords = { ...deferred }
  for (const ptyId of new Set([...typedBy.keys(), ...held.keys()])) {
    const kept = held.get(ptyId)
    records[ptyId] = { ...typedBy.get(ptyId), ...(kept ? { held: kept } : {}) }
  }
  void forkSavePaneMarks(records)
}

const paneRoot = (ptyId: string): number | null =>
  listRegisteredPtys().find((pty) => pty.ptyId === ptyId)?.pid ?? null

/** The processes below a marked pane's own shell that started since the mark, read before a
 *  person's line reaches it; none when the pane is not marked (nothing an agent left there to keep). */
const heldBeforeClear = (ptyId: string): HeldProcess[] | null =>
  typedBy.has(ptyId) ? forkProcessesBelow(paneRoot(ptyId), typedBy.get(ptyId)!.since) : null

function nextNote(ptyId: string): number {
  const seq = (noted.get(ptyId) ?? 0) + 1
  noted.set(ptyId, seq)
  return seq
}

function applyNote(
  ptyId: string,
  seq: number,
  by: string | null,
  below: HeldProcess[] | null = null,
  since = 0,
  chat?: string | null
): void {
  if (seq <= (applied.get(ptyId) ?? 0)) {
    return
  }
  applied.set(ptyId, seq)
  if (by === null) {
    const was = typedBy.get(ptyId)
    if (was === undefined) {
      return
    }
    typedBy.delete(ptyId)
    // BAD-1871: what was already running below the shell stays the agent's.
    const procs = [...(held.get(ptyId)?.procs ?? []), ...(below ?? [])].filter(
      (proc, at, all) =>
        forkProcessRunsNow(proc.pid) && all.findIndex((other) => other.pid === proc.pid) === at
    )
    if (procs.length > 0) {
      held.set(ptyId, { by: was.by, chat: was.chat, procs })
    }
    persist()
    return
  }
  const live = new Set(listRegisteredPtys().map((pty) => pty.ptyId))
  for (const map of [typedBy, noted, applied, held]) {
    for (const id of map.keys()) {
      if (!live.has(id) && id !== ptyId) {
        map.delete(id)
      }
    }
  }
  const was = typedBy.get(ptyId)
  if (was?.by !== by || was.chat !== chat || since < was.since) {
    typedBy.set(ptyId, { by, chat, since: Math.min(since, was?.since ?? since) })
    persist()
  }
}

/** Records that an agent (`by`, in words) typed a line into this pane at `since` (epoch ms, before
 *  the line reaches the shell), or started it (`since` 0: everything below its shell is the agent's).
 *  `chat` is the chat that agent is, null when it is none. */
export function forkMarkPaneAgentTyped(
  ptyId: string,
  by: string,
  since = Date.now(),
  chat?: string | null
): void {
  applyNote(ptyId, nextNote(ptyId), by, null, since, chat)
}

/** A person submitted a line in this pane: what runs there from now is theirs again. */
export function forkClearPaneAgentTyped(ptyId: string): void {
  applyNote(ptyId, nextNote(ptyId), null, heldBeforeClear(ptyId))
}

/** A line written under a judged caller: an agent's may-submit marks, a person's return clears.
 *  Judged later, applied in the order made. */
function noteByCaller(judge: PaneStarterJudge, ptyId: string, data: string): void {
  if (!forkMaySubmitLine(data)) {
    return
  }
  const seq = nextNote(ptyId)
  const since = Date.now()
  const clears = forkSubmitsLine(data)
  // Read now, before the line reaches the shell, in case a person's turns out to clear the mark.
  const below = clears ? heldBeforeClear(ptyId) : null
  void forkTrackAgentCreate(
    judge().then((by) => {
      if (by !== null || clears) {
        applyNote(ptyId, seq, by, below, since, judge.chat)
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

// The caller context lives in pane-starter-context.ts, which the CLI's graph may reach.
export { forkPaneStarterJudge, forkRunAsPaneStarter, type PaneStarterJudge }

function markIfAgent(judge: PaneStarterJudge, ptyId: string): void {
  const seq = nextNote(ptyId)
  void forkTrackAgentCreate(
    judge().then((by) => {
      if (by) {
        applyNote(ptyId, seq, by, null, 0, judge.chat)
      }
    })
  ).catch(() => {})
}

// Tabs an agent asked the window to open, whose pane the window spawns outside the call (paneKey
// tabId:leafId), kept this long for the spawn to arrive.
const AGENT_TAB_MS = 15_000
const agentTabs = new Map<string, { by: string; chat?: string | null; until: number }>()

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
    // BAD-1871: a surviving pane registered after the restart's restore gets its kept marks.
    restoreDeferred(ptyId)
    return
  }
  const judge = forkPaneStarterJudge()
  if (judge) {
    markIfAgent(judge, ptyId)
    return
  }
  const tab = tabOf(paneKey)
  const held = tab ? agentTabs.get(tab) : undefined
  if (tab && held) {
    agentTabs.delete(tab)
    if (held.until >= Date.now()) {
      forkMarkPaneAgentTyped(ptyId, held.by, 0, held.chat)
    }
  }
}

/** The window opened tab `tabId` at the request of the RPC call this runs under; its pane is
 *  spawned by the window, outside the call. */
export function forkNoteWindowTabCreated(tabId: string): void {
  const judge = forkPaneStarterJudge()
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
        forkMarkPaneAgentTyped(pty.ptyId, by, 0, judge.chat)
      }
      if (spawned.length === 0) {
        agentTabs.set(tabId, { by, chat: judge.chat, until: now + AGENT_TAB_MS })
      }
    })
  ).catch(() => {})
}

// The window-tab watcher (window-tab-create-watch.ts) reports through the context, so the desktop
// surface it wraps never imports this file.
forkSetWindowTabCreatedNote(forkNoteWindowTabCreated)

/** The runtime writes `data` to a pane (`writePtyFromRuntimeController`) under an RPC call: a line
 *  an agent may submit (the tmux shim's send-keys, a paired client's stream input) marks the pane,
 *  and a person's return (a phone, a paired window) clears it. */
export function forkNoteRuntimePaneWrite(ptyId: string, inputKind: string, data: string): void {
  const judge = forkPaneStarterJudge()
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

/** Who typed what runs in this pane, when an agent did; null when it is a person's. `path` is the
 *  walk's processes below the pane's shell: one an agent left running there (held) is the agent's. */
export async function forkPaneAgentTyped(
  ptyId: string,
  path: readonly number[] = []
): Promise<string | null> {
  return (await forkPaneAgentMark(ptyId, path))?.by ?? null
}

/** `forkPaneAgentTyped` with the chat that agent is: null when it is none, absent when not known. */
export async function forkPaneAgentMark(
  ptyId: string,
  path: readonly number[]
): Promise<{ by: string; chat?: string | null } | null> {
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
  const mark = typedBy.get(ptyId)
  if (mark) {
    return mark
  }
  const kept = held.get(ptyId)
  for (const proc of kept?.procs ?? []) {
    if (path.includes(proc.pid) && (await forkHeldProcessRuns(proc))) {
      const words = `${kept!.by}, whose process ${proc.pid} still runs there,`
      return { by: words, chat: kept!.chat }
    }
  }
  return null
}

function restoreRecord(ptyId: string, record: PaneMarkRecord): void {
  if (record.by !== undefined) {
    typedBy.set(ptyId, { by: record.by, chat: record.chat, since: record.since ?? 0 })
  }
  // A build before the macOS fix held the pane's own shell: never restore it as held.
  const procs = forkHeldOutsideShell(paneRoot(ptyId), record.held?.procs ?? [])
  if (record.held && procs.length > 0) {
    held.set(ptyId, { by: record.held.by, chat: record.held.chat, procs })
  }
}

function restoreDeferred(ptyId: string): void {
  const record = deferred[ptyId]
  if (record) {
    delete deferred[ptyId]
    if (!noted.has(ptyId)) {
      restoreRecord(ptyId, record)
    }
    persist()
  }
}

/** A pane closed: its marks go, here and in the data folder. */
export function forkForgetPaneMarks(ptyId: string): void {
  const had = typedBy.has(ptyId) || held.has(ptyId) || ptyId in deferred
  for (const map of [typedBy, noted, applied, held]) {
    map.delete(ptyId)
  }
  if (had) {
    delete deferred[ptyId]
    persist()
  }
}

/** After a restart: the surviving panes (`surviving`, the terminal daemon's sessions) get their kept
 *  marks back; a registered one at once, the rest when kept. A pane that did not survive loses its
 *  marks, unless the list is incomplete. Never undoes a note made since the start. */
export async function forkRestorePaneMarks(
  surviving: readonly string[],
  complete: boolean
): Promise<void> {
  const kept = await forkLoadPaneMarks()
  const alive = new Set(surviving)
  const registered = new Set(listRegisteredPtys().map((pty) => pty.ptyId))
  deferred = {}
  for (const [ptyId, record] of Object.entries(kept)) {
    if (complete && !alive.has(ptyId)) {
      continue
    }
    if (!registered.has(ptyId)) {
      deferred[ptyId] = record
      continue
    }
    if (!noted.has(ptyId)) {
      restoreRecord(ptyId, record)
    }
  }
  persist()
}

/** Tests only: the in-memory marks are dropped, as a restart drops them. */
export function forkDropPaneMarksInMemory(): void {
  for (const map of [typedBy, noted, applied, held]) {
    map.clear()
  }
  deferred = {}
}
