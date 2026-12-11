// BAD-1731 (FORK.md "Pairing and device approval need a person", the process tree): the agent
// markers are the CLI's own environment, which an agent can clear (`env -u CLAUDECODE ... orca`).
// The orca CLI also sends its process id over the local socket, and the host reads who started it:
// an agent program anywhere between the CLI and the pane's shell (or this host) makes it an agent's.
// Keep electron out of this file: orcad loads it.
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { listRegisteredPtys } from '../../memory/pty-registry'
import { recognizeAgentProcessFromCommandLine } from '../../../shared/agent-status/process/agent-process-recognition'

export type CallerProcess = { ppid: number; command: string }
/** One process, or null when it is not running. Throws when it cannot be read. */
export type CallerProcessRead = (pid: number) => Promise<CallerProcess | null>

const MAX_HOPS = 64
// A CLI whose shell is gone was re-parented to one of these: it was detached from what started it.
const ADOPTERS = new Set(['init', 'systemd', 'launchd'])

async function readLinuxProcess(pid: number): Promise<CallerProcess | null> {
  let stat: string
  try {
    stat = await readFile(`/proc/${pid}/stat`, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null
    }
    throw error
  }
  // The fields after `(comm)`: state, then ppid.
  const ppid = Number(
    stat
      .slice(stat.lastIndexOf(')') + 1)
      .trim()
      .split(/\s+/)[1]
  )
  const comm = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'))
  const argv = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')
  const command = argv.split('\0').filter(Boolean).join(' ')
  return { ppid, command: command || `(${comm})` }
}

function readDarwinProcess(pid: number): Promise<CallerProcess | null> {
  return new Promise((resolve, reject) => {
    execFile(
      '/bin/ps',
      ['-o', 'ppid=,command=', '-p', String(pid)],
      { timeout: 3_000 },
      (error, stdout) => {
        const match = /^\s*(\d+)\s+(.*)$/m.exec(stdout ?? '')
        if (match) {
          resolve({ ppid: Number(match[1]), command: match[2]!.trim() })
          return
        }
        // ps exits 1 with no row for a pid that is not running.
        if (error && (error as { code?: unknown }).code === 1) {
          resolve(null)
          return
        }
        reject(error ?? new Error(`ps gave no row for ${pid}`))
      }
    )
  })
}

let readSlot: CallerProcessRead | null = null

/** Tests only: read processes from a table instead of this host. */
export function setForkCallerProcessRead(read: CallerProcessRead | null): void {
  readSlot = read
}

function defaultRead(): CallerProcessRead | null {
  if (process.platform === 'linux') {
    return readLinuxProcess
  }
  return process.platform === 'darwin' ? readDarwinProcess : null
}

/** Whether this host can read the CLI's process tree (Linux and macOS). */
export function forkCallerProcessTreeReadable(): boolean {
  return (readSlot ?? defaultRead()) !== null
}

function executableName(command: string): string {
  const first = command.trim().split(/\s+/)[0] ?? ''
  return (first.split('/').pop() ?? '').replace(/^\((.*)\)$/, '$1').replace(/^-/, '')
}

/** The agent above the orca CLI that runs as `pid`, in words; null when none is. Reads from the CLI
 *  up to the shell of an Orca terminal, or this host's own process, whichever comes first. */
export async function forkCallerProcessAgent(pid: number): Promise<string | null> {
  const read = readSlot ?? defaultRead()
  if (!read || pid === process.pid) {
    return null
  }
  const paneRoots = new Set(
    listRegisteredPtys()
      .map((pty) => pty.pid)
      .filter((root): root is number => root !== null)
  )
  let current = pid
  const seen = new Set<number>()
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    if (current <= 1 || current === process.pid || seen.has(current)) {
      return null
    }
    seen.add(current)
    let row: CallerProcess | null
    try {
      row = await read(current)
    } catch {
      return `the orca CLI on this host, whose process ${pid} could not be read`
    }
    if (!row) {
      return hop === 0
        ? `the orca CLI on this host, which named process ${pid} and no such process runs`
        : null
    }
    const agent = recognizeAgentProcessFromCommandLine(row.command, {
      includeHeadlessOneShot: true
    })
    if (agent) {
      return `an agent (the orca CLI runs under ${agent.processName}, process ${current})`
    }
    if (hop === 0 && row.ppid > 1) {
      const parent = await read(row.ppid).catch(() => null)
      if (parent && ADOPTERS.has(executableName(parent.command))) {
        return `the orca CLI on this host, detached from the shell that started it (process ${pid})`
      }
    } else if (hop === 0 && row.ppid <= 1) {
      return `the orca CLI on this host, detached from the shell that started it (process ${pid})`
    }
    if (paneRoots.has(current)) {
      return null
    }
    current = row.ppid
  }
  return null
}
