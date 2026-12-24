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
// tell a chat's own terminal from another agent's. What an agent left running stays that agent's when
// another one types there (pane-held-owners.ts).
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
  type HeldProcess,
  type PaneProcess
} from './pane-process-snapshot'
import { forkHeldAfterLine, type PaneAgent } from './pane-held-owners'
import { forkKeepAgentTab, forkTabOfPane, forkTakeAgentTab } from './pane-agent-tabs'
import { forkIsEscapeKey, forkMaySubmitLine, forkSubmitsLine } from './pane-line-keys'

// Which agent, and since when (epoch ms; 0 for a pane an agent started, all of which is its).
const typedBy = new Map<string, PaneAgent & { since: number }>()
const creates = new Set<Promise<unknown>>()
// An agent's create is awaited this long by a walk that ends at an unmarked pane.
const CREATE_WAIT_MS = 10_000
// Per pane, the last note made and the last one applied: a note judged late never undoes a later one.
const noted = new Map<string, number>()
const applied = new Map<string, number>()
// What agents left running below a pane's shell when somebody else typed there.
const held = new Map<string, HeldProcess[]>()
// Kept marks of surviving panes not registered yet; written back with the rest.
let deferred: PaneMarkRecords = {}

function persist(): void {
  const records: PaneMarkRecords = { ...deferred }
  for (const ptyId of new Set([...typedBy.keys(), ...held.keys()])) {
    const kept = held.get(ptyId)
    const by = kept?.[0]?.by
    records[ptyId] = { ...typedBy.get(ptyId), ...(kept && by ? { held: { by, procs: kept } } : {}) }
  }
  void forkSavePaneMarks(records)
}

const paneRoot = (ptyId: string): number | null =>
  listRegisteredPtys().find((pty) => pty.ptyId === ptyId)?.pid ?? null

/** The processes below a marked pane's own shell that started since the mark, read before a line
 *  reaches it; none when no agent left anything there to keep. */
const runningBeforeLine = (ptyId: string): PaneProcess[] | null =>
  typedBy.has(ptyId) || held.has(ptyId)
    ? forkProcessesBelow(paneRoot(ptyId), typedBy.get(ptyId)?.since)
    : null

/** Keeps what ran before a line for the agents that left it there. */
function holdAfterLine(
  ptyId: string,
  below: PaneProcess[] | null,
  was: PaneAgent | undefined,
  typist: PaneAgent | null
): void {
  const procs = forkHeldAfterLine(held.get(ptyId) ?? [], below, was, typist).filter((proc) =>
    forkProcessRunsNow(proc.pid)
  )
  if (procs.length > 0) {
    held.set(ptyId, procs)
  } else {
    held.delete(ptyId)
  }
}

function nextNote(ptyId: string): number {
  const seq = (noted.get(ptyId) ?? 0) + 1
  noted.set(ptyId, seq)
  return seq
}

function applyNote(
  ptyId: string,
  seq: number,
  by: string | null,
  below: PaneProcess[] | null = null,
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
    holdAfterLine(ptyId, below, was, null)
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
  const another = was !== undefined && (was.by !== by || was.chat !== chat)
  if (another || held.has(ptyId)) {
    holdAfterLine(ptyId, below, was, { by, chat })
    persist()
  }
  if (!was || another || since < was.since) {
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
  // Read before the line reaches the shell; the same agent's next line changes nothing to read.
  const was = typedBy.get(ptyId)
  const same = was?.by === by && was.chat === chat && !held.has(ptyId)
  applyNote(ptyId, nextNote(ptyId), by, same ? null : runningBeforeLine(ptyId), since, chat)
}

/** A person submitted a line in this pane: what runs there from now is theirs again. */
export function forkClearPaneAgentTyped(ptyId: string): void {
  applyNote(ptyId, nextNote(ptyId), null, runningBeforeLine(ptyId))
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
  // Read now, before the line reaches the shell, in case it is not the marking agent's.
  const below = forkIsEscapeKey(data) ? null : runningBeforeLine(ptyId)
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
  const asked = forkTakeAgentTab(paneKey)
  if (asked) {
    forkMarkPaneAgentTyped(ptyId, asked.by, 0, asked.chat)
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
      const spawned = listRegisteredPtys().filter((pty) => forkTabOfPane(pty.paneKey) === tabId)
      for (const pty of spawned) {
        forkMarkPaneAgentTyped(pty.ptyId, by, 0, judge.chat)
      }
      if (spawned.length === 0) {
        forkKeepAgentTab(tabId, { by, chat: judge.chat })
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

/** `forkPaneAgentTyped` with the chat that agent is. A process left running (held) nearest to the
 *  caller says whose it is before the pane's mark does. */
export async function forkPaneAgentMark(
  ptyId: string,
  path: readonly number[]
): Promise<PaneAgent | null> {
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
  const kept = held.get(ptyId) ?? []
  for (const pid of path) {
    const proc = kept.find((entry) => entry.pid === pid)
    if (proc?.by && (await forkHeldProcessRuns(proc))) {
      return { by: `${proc.by}, whose process ${pid} still runs there,`, chat: proc.chat }
    }
  }
  return typedBy.get(ptyId) ?? null
}

function restoreRecord(ptyId: string, record: PaneMarkRecord): void {
  if (record.by !== undefined) {
    typedBy.set(ptyId, { by: record.by, chat: record.chat, since: record.since ?? 0 })
  }
  // A build before the macOS fix held the pane's own shell: never restore it as held.
  const procs = forkHeldOutsideShell(paneRoot(ptyId), record.held?.procs ?? [])
  if (procs.length > 0) {
    held.set(
      ptyId,
      // A build before this one kept one agent for all of them.
      procs.map((proc) =>
        proc.by === undefined ? { ...proc, by: record.held?.by, chat: record.held?.chat } : proc
      )
    )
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
