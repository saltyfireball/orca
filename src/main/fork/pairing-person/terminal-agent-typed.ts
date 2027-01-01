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
// BAD-2277: the lines of one pane apply in the order they were typed, however long it takes to find
// out who typed one; until then the pane is nobody's for certain. Owner and held processes are saved
// in one write, and the kept marks are read before the first use.
// BAD-2383: what runs in a pane is read without holding the main thread. The line it is read for waits
// behind the read (pane-line-hold.ts, or the sender awaits the note), and every later key behind the
// line. When the read does not finish, a person's line leaves the pane the agent's.
// Keep electron out of this file: orcad loads it.
import { AsyncLocalStorage } from 'node:async_hooks'
import { listRegisteredPtys } from '../../memory/pty-registry'
import { keepLine } from '../command-guards/typed-lines'
import {
  forkPaneStarterJudge,
  forkRunAsPaneStarter,
  forkSetWindowTabCreatedNote,
  type PaneStarterJudge
} from './pane-starter-context'
import {
  forkLoadPaneMarks,
  forkPaneMarksOnDisk,
  forkSavePaneMarks,
  type PaneMarkRecord,
  type PaneMarkRecords
} from './pane-agent-marks-file'
import {
  forkHeldProcessRuns,
  forkOwnShellOf,
  forkProcessesBelow,
  forkProcessRunsNow,
  type PaneProcess
} from './pane-process-snapshot'
import {
  FORK_TYPIST_LOST,
  FORK_TYPIST_PENDING,
  forkPaneAfterLine,
  type PaneAgent,
  type PaneLine,
  type PaneState
} from './pane-held-owners'
import {
  forkForgetAllShells,
  forkForgetShell,
  forkKeepShells,
  forkPaneOfShell,
  forkShellToKeep
} from './pane-kept-shells'
import { forkKeepAgentTab, forkTabOfPane, forkTakeAgentTab } from './pane-agent-tabs'
import { forkIsEscapeKey, forkMaySubmitLine, forkSubmitsLine } from './pane-line-keys'

// A call waits this long to learn who typed in its pane; then it is refused and may try again.
const TYPIST_WAIT_MS = 5_000
// A line whose typist is not known by then counts as an agent's of no known chat.
const JUDGE_LIMIT_MS = 30_000
const SAVE_WAIT_MS = 2_000

/** Who a judgment found: an agent, null for a person, or nothing to note. */
type Typist = PaneAgent | null | 'nothing'
/** What ran below a pane before a line; `unread` when that could not be read in time. */
type Below = PaneLine['below'] | 'unread'
/** `order` counts over all panes. `typist` and `below` absent: still being found out. */
type WaitingLine = {
  since: number
  order: number
  typist?: Typist
  below?: Below
  done: Promise<void>
  end: () => void
}

const panes = new Map<string, PaneState>()
// Per pane, the lines not applied yet, first typed first.
const waiting = new Map<string, WaitingLine[]>()
// Panes whose restored processes are still being looked through.
const cleaning = new Map<string, Promise<void>>()
// Tabs an agent may have asked for, by tab id, until that is known.
const waitingTabs = new Map<string, { order: number; done: Promise<void> }>()
let lastOrder = 0
// The order of the line a judgment is for: it asks who owned a pane before that line.
const judging = new AsyncLocalStorage<number>()
// Kept marks of panes not looked at since the start; null until read. Written back with the rest.
let deferred: PaneMarkRecords | null = null

// Panes given their marks back before this run registered them; they may still run.
const notRegisteredYet = new Set<string>()

function keptMarks(): PaneMarkRecords {
  if (!deferred) {
    deferred = forkLoadPaneMarks()
    forkKeepShells(deferred)
  }
  return deferred
}

/** The pane's state with each line typed before `before` applied, `unknown` standing for a typist
 *  still being found out. */
function stateOf(ptyId: string, unknown: PaneAgent, before = Infinity): PaneState {
  let state = panes.get(ptyId) ?? { held: [] }
  for (const line of waiting.get(ptyId) ?? []) {
    if (line.order < before) {
      state = isKnown(line)
        ? afterLine(state, line, line.typist, line.below)
        : afterLine(state, line, unknown, line.below ?? null)
    }
  }
  return state
}

type KnownLine = WaitingLine & { typist: Typist; below: Below }

const isKnown = (line: WaitingLine | undefined): line is KnownLine =>
  line?.typist !== undefined && line.below !== undefined

function afterLine(
  state: PaneState,
  { since }: { since: number },
  typist: Typist,
  read: Below
): PaneState {
  // Nobody knows what an agent left running there, so a person's line does not make the pane theirs.
  if (typist === 'nothing' || (typist === null && read === 'unread')) {
    return state
  }
  const next = forkPaneAfterLine(state, { since, below: read === 'unread' ? null : read }, typist)
  return next.held === state.held
    ? next
    : { ...next, held: next.held.filter((proc) => forkProcessRunsNow(proc.pid)) }
}

let saves = 0

function persist(): void {
  saves++
  const records: PaneMarkRecords = { ...keptMarks() }
  for (const ptyId of new Set([...panes.keys(), ...waiting.keys()])) {
    const { owner, held } = stateOf(ptyId, FORK_TYPIST_LOST)
    const by = held[0]?.by
    if (owner || by) {
      records[ptyId] = { ...owner, ...(by ? { held: { by, procs: held } } : {}) }
    }
  }
  const roots = Object.entries(records).map(
    ([ptyId, record]) => [ptyId, record, paneRoot(ptyId)] as const
  )
  void forkSavePaneMarks(async () => {
    const kept: PaneMarkRecords = {}
    for (const [ptyId, record, root] of roots) {
      kept[ptyId] = { ...record, shell: await forkShellToKeep(ptyId, root) }
    }
    return kept
  })
}

const paneRoot = (ptyId: string): number | null =>
  listRegisteredPtys().find((pty) => pty.ptyId === ptyId)?.pid ?? null

/** Whether an agent may have left something in this pane, so a line there waits for a read. */
export function forkPaneNeedsRead(ptyId: string): boolean {
  restoreKept(ptyId)
  return panes.has(ptyId) || waiting.has(ptyId)
}

/** The processes below a pane's own shell that started since it became an agent's, read before a
 *  line reaches it; null when no agent left anything there to keep. */
export function forkRunningBeforeLine(ptyId: string): Promise<PaneProcess[] | 'unread'> | null {
  if (!forkPaneNeedsRead(ptyId)) {
    return null
  }
  const state = panes.get(ptyId)
  const since = state?.owner?.since ?? waiting.get(ptyId)?.[0]?.since
  return forkProcessesBelow(paneRoot(ptyId), since, state?.held).then(
    (below) => below ?? 'unread',
    () => 'unread' as const
  )
}

function setPane(ptyId: string, state: PaneState): void {
  if (state.owner || state.held.length > 0) {
    panes.set(ptyId, state)
  } else {
    panes.delete(ptyId)
  }
}

function dropClosedPanes(but: string): void {
  const live = new Set(listRegisteredPtys().map((pty) => pty.ptyId))
  for (const id of panes.keys()) {
    if (live.has(id)) {
      notRegisteredYet.delete(id)
    } else if (id !== but && !notRegisteredYet.has(id)) {
      panes.delete(id)
    }
  }
}

/** Applies the lines all is known of, up to the first one still being found out. */
function applyKnown(ptyId: string, lines: WaitingLine[]): void {
  for (let line = lines[0]; isKnown(line); line = lines[0]) {
    lines.shift()
    if (line.typist && line.typist !== 'nothing') {
      dropClosedPanes(ptyId)
    }
    setPane(ptyId, afterLine(panes.get(ptyId) ?? { held: [] }, line, line.typist, line.below))
    line.end()
  }
  if (lines.length === 0) {
    waiting.delete(ptyId)
  }
}

/** Adds a line in the order typed. `told` takes what is found out of it, and applies what it can. */
function addLine(
  ptyId: string,
  since: number,
  typist: Typist | undefined,
  below: Promise<Below> | null
): WaitingLine & { told: (typist?: Typist) => void } {
  restoreKept(ptyId)
  const { promise: done, resolve: end } = Promise.withResolvers<void>()
  const line: WaitingLine = {
    since,
    order: ++lastOrder,
    typist,
    below: below === null ? null : undefined,
    done,
    end
  }
  const lines = waiting.get(ptyId) ?? []
  waiting.set(ptyId, lines)
  lines.push(line)
  const savedBefore = saves
  const told = (found?: Typist): void => {
    if (line.typist === undefined) {
      line.typist = found
    }
    if (waiting.get(ptyId) !== lines || !isKnown(line)) {
      return
    }
    const before = panes.get(ptyId)
    applyKnown(ptyId, lines)
    // A save made meanwhile kept the line as nobody's.
    if (saves !== savedBefore || waiting.has(ptyId) || panes.get(ptyId) !== before) {
      persist()
    }
  }
  void below?.then((read) => {
    line.below = read
    told()
  })
  return Object.assign(line, { told })
}

/** Notes a line whose typist is known; resolves once what ran before it is read. */
function noteKnown(
  ptyId: string,
  since: number,
  below: Promise<Below> | null,
  typist: PaneAgent | null
): Promise<void> {
  const line = addLine(ptyId, since, typist, below)
  line.told()
  return below ? below.then(() => {}) : Promise.resolve()
}

/** `promise`, or `late` when it takes longer than `ms`. */
async function within<T>(promise: Promise<T>, ms: number, late: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(late), ms)
  })
  try {
    return await Promise.race([promise, limit])
  } finally {
    clearTimeout(timer)
  }
}

/** Who a judge names, asked as of `order`; an agent of no known chat when it fails or never ends. */
function typistBy(judge: PaneStarterJudge, order: number): Promise<PaneAgent | null> {
  const read = judging
    .run(order, judge)
    .then((by) => (by === null ? null : { by, chat: judge.chat }))
    .catch(() => FORK_TYPIST_LOST)
  return within(read, JUDGE_LIMIT_MS, FORK_TYPIST_LOST)
}

/** Notes a line whose typist `judge` finds out; `keep` says what of that counts. */
function noteJudged(
  ptyId: string,
  since: number,
  below: Promise<Below> | null,
  judge: PaneStarterJudge,
  keep: (typist: PaneAgent | null) => Typist
): void {
  const line = addLine(ptyId, since, undefined, below)
  // A person's typing is known at once and saves nothing here.
  const saving = setImmediate(persist)
  void typistBy(judge, line.order).then((typist) => {
    clearImmediate(saving)
    line.told(keep(typist))
  })
}

/** Records that an agent (`by`, in words) typed a line into this pane at `since` (epoch ms, before
 *  the line reaches the shell), or started it (`since` 0: everything below its shell is the agent's).
 *  `chat` is the chat that agent is, null when it is none. Resolves once the line may be typed. */
export function forkMarkPaneAgentTyped(
  ptyId: string,
  by: string,
  since = Date.now(),
  chat?: string | null
): Promise<void> {
  // The same agent's next line changes nothing to read.
  restoreKept(ptyId)
  const was = panes.get(ptyId)
  const same =
    was?.owner?.by === by && was.owner.chat === chat && was.held.length === 0 && !waiting.has(ptyId)
  return noteKnown(ptyId, since, same ? null : forkRunningBeforeLine(ptyId), { by, chat })
}

/** Resolves once the marks made so far are on disk, or after a short while. */
export async function forkPaneMarksKept(): Promise<void> {
  await within(forkPaneMarksOnDisk(), SAVE_WAIT_MS, undefined)
}

/** A person submits a line in this pane: what runs there from now is theirs again. `below`: what ran
 *  there, when it is read already. Resolves once the line may be typed. */
export function forkClearPaneAgentTyped(
  ptyId: string,
  below: Promise<Below> | null = forkRunningBeforeLine(ptyId)
): Promise<void> {
  return noteKnown(ptyId, Date.now(), below, null)
}

/** A line written under a judged caller: an agent's may-submit marks, a person's return clears.
 *  Judged later, applied in the order made. Returns the read the line has to wait for. */
function noteByCaller(
  judge: PaneStarterJudge,
  ptyId: string,
  data: string
): Promise<unknown> | null {
  if (!forkMaySubmitLine(data)) {
    return null
  }
  const clears = forkSubmitsLine(data)
  // Read before the line reaches the shell, in case it is not the marking agent's.
  const below = forkIsEscapeKey(data) ? null : forkRunningBeforeLine(ptyId)
  noteJudged(ptyId, Date.now(), below, judge, (typist) =>
    typist !== null || clears ? typist : 'nothing'
  )
  return below
}

/** The window's own keys: a line a person submits (`driving` input with a return) clears the mark.
 *  Startup commands (`launch`) and a program's query replies are not a person's line. */
export const forkIsPersonLine = (inputKind: string, data: string): boolean =>
  inputKind === 'driving' && forkSubmitsLine(data)

/** Notes the window's keys as they are written; `below` is what the line waited for. */
export function forkNoteRendererPaneInput(
  ptyId: string,
  inputKind: string,
  data: string,
  below?: Promise<Below> | null
): void {
  if (forkIsPersonLine(inputKind, data)) {
    void forkClearPaneAgentTyped(ptyId, below)
    keepLine(ptyId, '')
  }
}

// The caller context lives in pane-starter-context.ts, which the CLI's graph may reach.
export { forkPaneStarterJudge, forkRunAsPaneStarter, type PaneStarterJudge }

/** A pane was spawned (`publishCommittedPtySpawn`). A new process started under an agent's RPC call,
 *  or in a tab an agent asked the window to open, is the agent's, command or not: its shell runs
 *  startup files an agent can write. A reattach starts nothing. */
export function forkNotePaneSpawned(
  ptyId: string,
  paneKey: string | null,
  reattach: boolean
): void {
  if (reattach) {
    // BAD-1871: a surviving pane gets its kept marks.
    restoreKept(ptyId)
    return
  }
  delete keptMarks()[ptyId]
  forkForgetShell(ptyId)
  const judge = forkPaneStarterJudge()
  if (judge) {
    noteJudged(ptyId, 0, null, judge, (typist) => typist ?? 'nothing')
    return
  }
  const asked = forkTakeAgentTab(paneKey)
  if (asked) {
    void forkMarkPaneAgentTyped(ptyId, asked.by, 0, asked.chat)
  }
}

/** The window opened tab `tabId` at the request of the RPC call this runs under; its pane is
 *  spawned by the window, outside the call. */
export function forkNoteWindowTabCreated(tabId: string): void {
  const judge = forkPaneStarterJudge()
  if (!judge) {
    return
  }
  const order = ++lastOrder
  const done = typistBy(judge, order).then((typist) => {
    waitingTabs.delete(tabId)
    if (!typist) {
      return
    }
    const spawned = listRegisteredPtys().filter((pty) => forkTabOfPane(pty.paneKey) === tabId)
    for (const pty of spawned) {
      void forkMarkPaneAgentTyped(pty.ptyId, typist.by, 0, typist.chat)
    }
    if (spawned.length === 0) {
      forkKeepAgentTab(tabId, typist)
    }
  })
  waitingTabs.set(tabId, { order, done })
}

// The window-tab watcher (window-tab-create-watch.ts) reports through the context, so the desktop
// surface it wraps never imports this file.
forkSetWindowTabCreatedNote(forkNoteWindowTabCreated)

/** The runtime writes `data` to a pane (`writePtyFromRuntimeController`) under an RPC call: a line
 *  an agent may submit (the tmux shim's send-keys, a paired client's stream input) marks the pane,
 *  and a person's return (a phone, a paired window) clears it. Returns the read the write has to wait
 *  for (pane-line-hold.ts), null for none. */
export function forkNoteRuntimePaneWrite(
  ptyId: string,
  inputKind: string,
  data: string
): Promise<unknown> | null {
  const judge = forkPaneStarterJudge()
  return judge && inputKind !== 'query-reply' ? noteByCaller(judge, ptyId, data) : null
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
 *  caller says whose it is before the pane's mark does. A line just typed there is waited for; when
 *  its typist stays unknown the answer is `FORK_TYPIST_PENDING`. */
export async function forkPaneAgentMark(
  ptyId: string,
  path: readonly number[]
): Promise<PaneAgent | null> {
  restoreKept(ptyId)
  const before = judging.getStore()
  const pending = pendingFor(ptyId, before)
  if (pending.length > 0) {
    await within<unknown>(Promise.all(pending), TYPIST_WAIT_MS, null)
  }
  // The tab's pane is not marked yet, so nothing below says it may be an agent's.
  const tabPending = pendingTab(ptyId, before) !== undefined
  const { owner, held } = stateOf(ptyId, FORK_TYPIST_PENDING, before)
  for (const pid of path) {
    const proc = held.find((entry) => entry.pid === pid)
    if (proc?.by && (await forkHeldProcessRuns(proc))) {
      return { by: `${proc.by}, whose process ${pid} still runs there,`, chat: proc.chat }
    }
  }
  return owner ?? (tabPending ? FORK_TYPIST_PENDING : null)
}

/** The marked pane rooted at process `pid` that this run has not registered yet. */
export async function forkPaneNotRegistered(pid: number): Promise<string | undefined> {
  keptMarks()
  return forkPaneOfShell(pid)
}

function pendingTab(ptyId: string, before = Infinity): Promise<void> | undefined {
  const pane = listRegisteredPtys().find((pty) => pty.ptyId === ptyId)
  const tab = waitingTabs.get(forkTabOfPane(pane?.paneKey) ?? '')
  return tab && tab.order < before ? tab.done : undefined
}

function pendingFor(ptyId: string, before = Infinity): Promise<void>[] {
  const lines = (waiting.get(ptyId) ?? []).filter((line) => line.order < before)
  const tab = pendingTab(ptyId, before)
  const cleaned = cleaning.get(ptyId)
  return [...lines.map((line) => line.done), ...(tab ? [tab] : []), ...(cleaned ? [cleaned] : [])]
}

function restoredState(record: PaneMarkRecord): PaneState {
  const procs = (record.held?.procs ?? []).filter((proc) => forkProcessRunsNow(proc.pid))
  return {
    ...(record.by === undefined
      ? {}
      : { owner: { by: record.by, chat: record.chat, since: record.since ?? 0 } }),
    // A build before BAD-2107 kept one agent for all of them.
    held: procs.map((proc) =>
      proc.by === undefined ? { ...proc, by: record.held?.by, chat: record.held?.chat } : proc
    )
  }
}

/** A build before the macOS fix held the pane's own shell: it is dropped from what was restored. Held
 *  until that is read, and when it cannot be. */
function dropOwnShell(ptyId: string, { held }: PaneState): void {
  if (held.length === 0) {
    return
  }
  const cleaned = forkOwnShellOf(paneRoot(ptyId), held)
    .catch(() => [])
    .then((shell) => {
      if (cleaning.get(ptyId) !== cleaned) {
        return
      }
      cleaning.delete(ptyId)
      const state = panes.get(ptyId)
      if (shell.length > 0 && state) {
        const own = (pid: number, started: string): boolean =>
          shell.some((proc) => proc.pid === pid && proc.started === started)
        setPane(ptyId, {
          ...state,
          held: state.held.filter((proc) => !own(proc.pid, proc.started))
        })
        persist()
      }
    })
  cleaning.set(ptyId, cleaned)
}

/** Gives a pane its kept marks back, before anything else is noted or asked of it. */
function restoreKept(ptyId: string): void {
  const kept = keptMarks()
  if (Object.hasOwn(kept, ptyId)) {
    const record = kept[ptyId]!
    delete kept[ptyId]
    if (paneRoot(ptyId) === null) {
      notRegisteredYet.add(ptyId)
    }
    const state = restoredState(record)
    setPane(ptyId, state)
    dropOwnShell(ptyId, state)
  }
}

/** A pane closed: its marks go, here and in the data folder. */
export function forkForgetPaneMarks(ptyId: string): void {
  keepLine(ptyId, '')
  const kept = keptMarks()
  const had = panes.has(ptyId) || waiting.has(ptyId) || Object.hasOwn(kept, ptyId)
  const lines = waiting.get(ptyId) ?? []
  panes.delete(ptyId)
  waiting.delete(ptyId)
  cleaning.delete(ptyId)
  delete kept[ptyId]
  forkForgetShell(ptyId)
  notRegisteredYet.delete(ptyId)
  for (const line of lines) {
    line.end()
  }
  if (had) {
    persist()
  }
}

/** After a restart: the surviving panes (`surviving`, the terminal daemon's sessions) keep their
 *  marks; a registered one is read now, the rest when first used. A pane that did not survive loses
 *  its marks, unless the list is incomplete. */
export async function forkRestorePaneMarks(
  surviving: readonly string[],
  complete: boolean
): Promise<void> {
  const alive = new Set(surviving)
  const registered = new Set(listRegisteredPtys().map((pty) => pty.ptyId))
  for (const ptyId of Object.keys(keptMarks())) {
    if (complete && !alive.has(ptyId)) {
      delete keptMarks()[ptyId]
      forkForgetShell(ptyId)
    } else if (registered.has(ptyId)) {
      restoreKept(ptyId)
    }
  }
  if (complete) {
    for (const ptyId of notRegisteredYet) {
      if (!alive.has(ptyId)) {
        forkForgetPaneMarks(ptyId)
      }
    }
  }
  persist()
}

/** Tests only: the in-memory marks are dropped, as a restart drops them. */
export function forkDropPaneMarksInMemory(): void {
  panes.clear()
  waiting.clear()
  cleaning.clear()
  waitingTabs.clear()
  forkForgetAllShells()
  notRegisteredYet.clear()
  deferred = null
}
