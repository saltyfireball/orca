// BAD-1871 (FORK.md "Pairing and device approval need a person", a pane an agent typed into): when a
// person's line clears an agent's mark, what the agent left running below the pane's shell (a
// background or delayed command) stays the agent's. A process is told by its pid and start time, so
// a reused pid is not mistaken for it. Linux reads /proc, macOS /bin/ps; Windows reads nothing.
// BAD-1871 (macOS live check): the pane's own shell is never held. macOS roots each pane at
// /usr/bin/login with the person's shell as its child, so the walk below the registered pid starts
// at that shell; it and what ran below it before the agent typed (a prompt helper) are the person's.
// BAD-2383: nothing here waits for a process or a file on the main thread. A read takes READ_LIMIT_MS at
// most and answers null when it did not finish, which the caller treats as the careful case.
// Keep electron out of this file: orcad loads it.
import { readdir, readFile } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { forkRunsGivenScript, type PaneAgent } from './pane-held-owners'

/** `by` and `chat`: the agent it is (BAD-2107); a record of an earlier build names none. */
export type HeldProcess = { pid: number; started: string } & Partial<PaneAgent>
/** `readsLine`: a line typed in the pane now may be run by it (BAD-2107). */
export type PaneProcess = { pid: number; started: string; readsLine: boolean }
/** One row of the process table: its parent and when it started (`started` names the start, `at`
 *  is it in epoch ms where the host can tell, rounded down to `resolutionMs`), and whether typed
 *  input may go to it: it is in its terminal's foreground, or stopped (`fg` brings it there). */
export type ProcessRow = {
  pid: number
  ppid: number
  started: string
  at?: number
  foreground?: boolean
  /** The command line (argv joined), where reading the rows gives it. */
  command?: string
}

export type ProcessTable = {
  rows: () => Promise<ProcessRow[]>
  started: (pid: number) => Promise<string | null>
  runs: (pid: number) => boolean
  /** The command line of a process whose row has none, or null when it cannot be read. */
  command?: (pid: number) => Promise<string | null>
  /** How coarse `at` is: a process with `at + resolutionMs <= t` surely started before `t`. */
  resolutionMs?: number
}

// The line a read comes before waits for it, so it is given up early.
const READ_LIMIT_MS = 1_000
// Rows read at once on Linux.
const READ_BATCH = 64

function signalRuns(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function linuxStat(stat: string): { ppid: number; started: string; foreground: boolean } {
  // The fields after `(comm)`: state, ppid, pgrp, session, tty, tpgid; the start time is the 22nd overall.
  const fields = stat
    .slice(stat.lastIndexOf(')') + 1)
    .trim()
    .split(/\s+/)
  return {
    ppid: Number(fields[1]),
    started: fields[19] ?? '',
    foreground: fields[2] === fields[5] || fields[0] === 'T'
  }
}

let ticksPerSecond: Promise<number> | null = null

/** Linux start times are clock ticks since boot (the clock /proc/uptime reads). */
function linuxTicks(): Promise<number> {
  ticksPerSecond ??= runProcess({
    program: 'getconf',
    args: ['CLK_TCK'],
    timeoutMs: READ_LIMIT_MS
  }).then(
    ({ stdout }) => Number(stdout) || 100,
    () => 100
  )
  return ticksPerSecond
}

async function linuxRow(pid: number, hz: number): Promise<ProcessRow | null> {
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null)
  if (stat === null) {
    // Gone between the listing and the read.
    return null
  }
  const row = linuxStat(stat)
  return { pid, ...row, at: (Number(row.started) / hz) * 1_000 }
}

const linux: ProcessTable = {
  rows: async () => {
    const hz = await linuxTicks()
    const uptime = Number((await readFile('/proc/uptime', 'utf8')).split(' ')[0])
    const bootedAt = Date.now() - uptime * 1_000
    const pids = (await readdir('/proc')).filter((name) => /^\d+$/.test(name)).map(Number)
    const rows: ProcessRow[] = []
    for (let at = 0; at < pids.length; at += READ_BATCH) {
      const batch = await Promise.all(
        pids.slice(at, at + READ_BATCH).map((pid) => linuxRow(pid, hz))
      )
      for (const row of batch) {
        if (row) {
          const startedAt = bootedAt + row.at!
          rows.push({ ...row, at: Number.isFinite(startedAt) ? startedAt : undefined })
        }
      }
    }
    return rows
  },
  command: async (pid) => {
    const argv = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => null)
    return argv === null ? null : argv.split('\0').filter(Boolean).join(' ')
  },
  // A tick, and the two clocks read a moment apart.
  resolutionMs: 50,
  started: async (pid) => {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null)
    return stat === null ? null : linuxStat(stat).started
  },
  runs: signalRuns
}

// lstart in the C locale, which Date.parse reads, whatever the person's language.
const PS_ENV = { ...process.env, LC_ALL: 'C' }

async function ps(args: string[]): Promise<string> {
  const { stdout, timedOut, outputTruncated } = await runProcess({
    program: '/bin/ps',
    args,
    env: PS_ENV,
    timeoutMs: READ_LIMIT_MS,
    maxOutputBytes: 16 * 1024 * 1024
  })
  if (timedOut || outputTruncated) {
    throw new Error('ps did not finish')
  }
  return stdout
}

// pid, ppid, pgid, tpgid, state, lstart (`Fri Jan  1 13:20:00 2027`), command.
const PS_ROW =
  /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d{4})(?:\s+(.*?))?\s*$/

/** The rows of macOS `ps -A -ww -o pid=,ppid=,pgid=,tpgid=,state=,lstart=,command=`. */
export function forkParseDarwinRows(text: string): ProcessRow[] {
  const rows: ProcessRow[] = []
  for (const line of text.split('\n')) {
    const match = PS_ROW.exec(line)
    if (match) {
      const at = Date.parse(match[6]!)
      rows.push({
        pid: Number(match[1]),
        ppid: Number(match[2]),
        started: match[6]!,
        foreground: match[3] === match[4] || match[5]!.startsWith('T'),
        ...(match[7] ? { command: match[7] } : {}),
        ...(Number.isFinite(at) ? { at } : {})
      })
    }
  }
  return rows
}

const darwin: ProcessTable = {
  // One ps for everything: a ps for each process below a pane took as long again each time.
  rows: async () => {
    const rows = forkParseDarwinRows(
      await ps(['-A', '-ww', '-o', 'pid=,ppid=,pgid=,tpgid=,state=,lstart=,command='])
    )
    if (rows.length === 0) {
      throw new Error('ps named no process')
    }
    return rows
  },
  started: async (pid) =>
    (await ps(['-o', 'lstart=', '-p', String(pid)]).catch(() => '')).trim() || null,
  runs: signalRuns,
  // lstart names the second.
  resolutionMs: 1_000
}

let tableSlot: ProcessTable | null = null

/** Tests only: read processes from a fake table instead of this host. */
export function setForkPaneProcessTable(table: ProcessTable | null): void {
  tableSlot = table
}

function table(): ProcessTable | null {
  if (tableSlot) {
    return tableSlot
  }
  if (process.platform === 'linux') {
    return linux
  }
  return process.platform === 'darwin' ? darwin : null
}

// A login wrapper's child is the shell it started at once; a child started later is not.
const LOGIN_CHILD_MS = 2_000

/** Every process now; null when they could not be read in time, none on a host that reads none. */
function readRows(read: ProcessTable | null): Promise<ProcessRow[] | null> {
  if (!read) {
    return Promise.resolve([])
  }
  return withTimeout<ProcessRow[] | null>(read.rows(), READ_LIMIT_MS, null)
}

async function commandOf(read: ProcessTable | null, row: ProcessRow): Promise<string | null> {
  return row.command ?? (await read?.command?.(row.pid).catch(() => null)) ?? null
}

function childrenOf(rows: ProcessRow[]): Map<number, ProcessRow[]> {
  const children = new Map<number, ProcessRow[]>()
  for (const row of rows) {
    const list = children.get(row.ppid) ?? []
    list.push(row)
    children.set(row.ppid, list)
  }
  return children
}

/** Whether a command line runs login(1), as macOS roots each pane (`/usr/bin/login -flpq ...`). */
function isLoginWrapper(command: string | null | undefined): boolean {
  const first = command?.trim().split(/\s+/)[0] ?? ''
  return first.split('/').pop()?.replace(/^-/, '') === 'login'
}

/** The pane's own shell: the registered process, and when that is a login wrapper, the child it
 *  started with it (the person's interactive shell, whatever it exec'd into since). login forks
 *  that one child only; a child of a root renamed `login` later (`exec -a`) started long after the
 *  root and is not taken for its shell. */
async function shellChain(
  read: ProcessTable | null,
  rows: ProcessRow[],
  children: Map<number, ProcessRow[]>,
  rootPid: number
): Promise<Set<number>> {
  const chain = new Set([rootPid])
  const root = rows.find((row) => row.pid === rootPid)
  if (root?.at === undefined || !isLoginWrapper(await commandOf(read, root))) {
    return chain
  }
  const first = (children.get(rootPid) ?? [])
    .filter((row) => row.at !== undefined)
    .sort((a, b) => a.at! - b.at! || a.pid - b.pid)[0]
  const slack = LOGIN_CHILD_MS + (read?.resolutionMs ?? 0)
  if (first && first.at! - root.at <= slack) {
    chain.add(first.pid)
  }
  return chain
}

/** The pane's own shell among `procs` (see `shellChain`), which a build before the macOS fix held;
 *  none when that cannot be read, so it stays held. */
export async function forkOwnShellOf(
  rootPid: number | null,
  procs: readonly HeldProcess[]
): Promise<HeldProcess[]> {
  const read = table()
  const rows = rootPid === null || procs.length === 0 ? null : await readRows(read)
  if (!rows || rootPid === null) {
    return []
  }
  const shell = await shellChain(read, rows, childrenOf(rows), rootPid)
  return procs.filter((proc) => shell.has(proc.pid))
}

/** The processes that typed input may reach now or once what they wait for ends: those in the
 *  foreground (or where the host cannot tell) and all above them. */
function nearInput(rows: ProcessRow[]): Set<number> {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const near = new Set<number>()
  for (const row of rows) {
    let at = row.foreground === false ? undefined : row
    while (at && !near.has(at.pid)) {
      near.add(at.pid)
      at = byPid.get(at.ppid)
    }
  }
  return near
}

/** What an agent may have left running below the pane whose registered process is `rootPid`, read
 *  before the line reaches the shell (the writers hold it back until then): every process below the pane's own shell
 *  that did not surely start before `since` (epoch ms; the agent's mark), and that is not that
 *  shell. A process started before is the person's (their shell, a prompt helper); one whose start
 *  the host cannot tell is kept, and so is one of `held`, an agent's from an earlier line. Null when
 *  the processes could not be read in time. */
export async function forkProcessesBelow(
  rootPid: number | null,
  since = 0,
  held: readonly HeldProcess[] = []
): Promise<PaneProcess[] | null> {
  if (rootPid === null) {
    return []
  }
  const read = table()
  const rows = await readRows(read)
  if (!rows) {
    return null
  }
  const children = childrenOf(rows)
  const chain = await shellChain(read, rows, children, rootPid)
  const resolution = read?.resolutionMs ?? 0
  const near = nearInput(rows)
  const below: PaneProcess[] = []
  const queue = [rootPid]
  const seen = new Set<number>(queue)
  while (queue.length > 0) {
    for (const child of children.get(queue.shift()!) ?? []) {
      if (seen.has(child.pid)) {
        continue
      }
      seen.add(child.pid)
      queue.push(child.pid)
      const before =
        child.at !== undefined &&
        child.at + resolution <= since &&
        !held.some(({ pid }) => pid === child.pid)
      if (!chain.has(child.pid) && !before) {
        const readsLine = near.has(child.pid) && !forkRunsGivenScript(await commandOf(read, child))
        below.push({ pid: child.pid, started: child.started, readsLine })
      }
    }
  }
  return below
}

/** Whether a process runs as `pid` now, whichever it is (to drop held ones that ended). */
export function forkProcessRunsNow(pid: number): boolean {
  const read = table()
  return read !== null && read.runs(pid)
}

/** When the process that runs as `pid` now started, or null when none does or that is not told. */
export async function forkProcessStart(pid: number): Promise<string | null> {
  return (
    (await table()
      ?.started(pid)
      .catch(() => null)) ?? null
  )
}

/** Whether `held` is still the process running as its pid (same start time). */
export async function forkHeldProcessRuns(held: HeldProcess): Promise<boolean> {
  return (await forkProcessStart(held.pid)) === held.started
}
