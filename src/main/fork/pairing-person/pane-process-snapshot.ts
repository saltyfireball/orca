// BAD-1871 (FORK.md "Pairing and device approval need a person", a pane an agent typed into): when a
// person's line clears an agent's mark, what the agent left running below the pane's shell (a
// background or delayed command) stays the agent's. A process is told by its pid and start time, so
// a reused pid is not mistaken for it. Linux reads /proc, macOS /bin/ps; Windows reads nothing.
// Keep electron out of this file: orcad loads it.
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

export type HeldProcess = { pid: number; started: string }
/** One row of the process table: its parent and when it started. */
export type ProcessRow = { pid: number; ppid: number; started: string }

export type ProcessTable = {
  rows: () => ProcessRow[]
  started: (pid: number) => Promise<string | null>
  runs: (pid: number) => boolean
}

function signalRuns(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function linuxStat(stat: string): { ppid: number; started: string } {
  // The fields after `(comm)`: state, ppid, ... and the start time is the 22nd field overall.
  const fields = stat
    .slice(stat.lastIndexOf(')') + 1)
    .trim()
    .split(/\s+/)
  return { ppid: Number(fields[1]), started: fields[19] ?? '' }
}

const linux: ProcessTable = {
  rows: () => {
    const rows: ProcessRow[] = []
    for (const name of readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) {
        continue
      }
      try {
        rows.push({ pid: Number(name), ...linuxStat(readFileSync(`/proc/${name}/stat`, 'utf8')) })
      } catch {
        // Gone between the listing and the read.
      }
    }
    return rows
  },
  started: async (pid) => {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null)
    return stat === null ? null : linuxStat(stat).started
  },
  runs: (pid) => existsSync(`/proc/${pid}`)
}

const darwin: ProcessTable = {
  rows: () => {
    const out = execFileSync('/bin/ps', ['-A', '-o', 'pid=,ppid=,lstart='], {
      encoding: 'utf8',
      timeout: 3_000
    })
    const rows: ProcessRow[] = []
    for (const line of out.split('\n')) {
      const match = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line)
      if (match) {
        rows.push({ pid: Number(match[1]), ppid: Number(match[2]), started: match[3]! })
      }
    }
    return rows
  },
  started: (pid) =>
    new Promise((resolve) => {
      execFile('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { timeout: 3_000 }, (_e, out) => {
        const started = String(out ?? '').trim()
        resolve(started || null)
      })
    }),
  runs: signalRuns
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

/** Every process below `rootPid` now, read at once (before the person's line reaches the shell). */
export function forkProcessesBelow(rootPid: number): HeldProcess[] {
  const read = table()
  let rows: ProcessRow[]
  try {
    rows = read ? read.rows() : []
  } catch {
    return []
  }
  const children = new Map<number, ProcessRow[]>()
  for (const row of rows) {
    const list = children.get(row.ppid) ?? []
    list.push(row)
    children.set(row.ppid, list)
  }
  const below: HeldProcess[] = []
  const queue = [rootPid]
  const seen = new Set<number>(queue)
  while (queue.length > 0) {
    for (const child of children.get(queue.shift()!) ?? []) {
      if (!seen.has(child.pid)) {
        seen.add(child.pid)
        below.push({ pid: child.pid, started: child.started })
        queue.push(child.pid)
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

/** Whether `held` is still the process running as its pid (same start time). */
export async function forkHeldProcessRuns(held: HeldProcess): Promise<boolean> {
  const read = table()
  return read !== null && (await read.started(held.pid).catch(() => null)) === held.started
}
