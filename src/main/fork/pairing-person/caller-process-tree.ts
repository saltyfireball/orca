// BAD-1731 (FORK.md "Pairing and device approval need a person", the process tree): the agent
// markers are the CLI's own environment, which an agent can clear (`env -u CLAUDECODE ... orca`).
// The orca CLI also sends its process id over the local socket, and the host reads who started it:
// an agent program anywhere between the CLI and the pane's shell (or this host) makes it an agent's.
// Keep electron out of this file: orcad loads it.
import { execFile } from 'node:child_process'
import { readFile, readlink } from 'node:fs/promises'
import { basename } from 'node:path'
import { listRegisteredPtys } from '../../memory/pty-registry'
import { recognizeAgentProcessFromCommandLine } from '../../../shared/agent-status/process/agent-process-recognition'
import { forkIsSshLogin, forkIsTerminalHost } from './caller-process-anchors'
import { forkPaneAgentTyped, forkPaneNotRegistered } from './terminal-agent-typed'
import { forkHostStarterOf } from './host-started-programs'

/** `executable` is the program's real name where the host reads one (Linux); argv can be any name.
 *  `terminal`: the process has a controlling terminal (BAD-1874); absent reads as none. */
export type CallerProcess = {
  ppid: number
  command: string
  executable?: string
  terminal?: boolean
}
/** One process, or null when it is not running. Throws when it cannot be read. */
export type CallerProcessRead = (pid: number) => Promise<CallerProcess | null>

const MAX_HOPS = 64
// A process whose parent is gone was re-parented to one of these: detached from what started it.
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
  // The fields after `(comm)`: state, ppid, pgrp, session, tty_nr (0: no terminal).
  const fields = stat
    .slice(stat.lastIndexOf(')') + 1)
    .trim()
    .split(/\s+/)
  const ppid = Number(fields[1])
  const comm = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'))
  const argv = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')
  const command = argv.split('\0').filter(Boolean).join(' ')
  // BAD-1821: the executable, not argv (`exec -a sshd sh` is still sh); comm where it is not ours.
  const exe = await readlink(`/proc/${pid}/exe`).catch(() => null)
  const executable = exe ? basename(exe.replace(/ \(deleted\)$/, '')) : comm
  return { ppid, command: command || `(${comm})`, executable, terminal: Number(fields[4]) !== 0 }
}

function readDarwinProcess(pid: number): Promise<CallerProcess | null> {
  return new Promise((resolve, reject) => {
    execFile(
      '/bin/ps',
      ['-o', 'ppid=,tty=,command=', '-p', String(pid)],
      { timeout: 3_000 },
      (error, stdout) => {
        // tty is `??` for a process with no terminal.
        const match = /^\s*(\d+)\s+(\S+)\s+(.*)$/m.exec(stdout ?? '')
        if (match) {
          resolve({
            ppid: Number(match[1]),
            command: match[3]!.trim(),
            terminal: match[2]!.startsWith('tty')
          })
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
let platformSlot: NodeJS.Platform | null = null

/** Tests only: read processes from a table instead of this host, as `platform` names them. */
export function setForkCallerProcessRead(
  read: CallerProcessRead | null,
  platform: NodeJS.Platform | null = null
): void {
  readSlot = read
  platformSlot = read ? platform : null
}

/** The one-process read of this host, or null where it has none; shared with the chat caller check (BAD-1132). */
export function forkCallerProcessReader(): CallerProcessRead | null {
  return readSlot ?? defaultRead()
}

function defaultRead(): CallerProcessRead | null {
  if (process.platform === 'linux') {
    return readLinuxProcess
  }
  return process.platform === 'darwin' ? readDarwinProcess : null
}

/** Whether this host can read the CLI's process tree (Linux and macOS). */
export function forkCallerProcessTreeReadable(): boolean {
  return forkCallerProcessReader() !== null
}

/** macOS: the name a command line gives. BAD-1821: a program that sets a process title writes
 *  `NAME: ...` (`sshd-session: alex [priv]`, `sshd: alex@ttys001`), so a colon ends the name. */
function executableName(command: string): string {
  const first = command.trim().split(/\s+/)[0] ?? ''
  return (first.split('/').pop() ?? '')
    .replace(/^\((.*)\)$/, '$1')
    .replace(/^-/, '')
    .replace(/:$/, '')
}

/** BAD-1863: the CLI below `child`, a program this host started itself; null when a person asked for it. */
function hostStarted(child: number): string | null {
  const starter = forkHostStarterOf(child)
  if (starter?.person) {
    return null
  }
  return starter
    ? `the orca CLI run by ${starter.what} (process ${child}, which this host started)`
    : `the orca CLI run by a program this host started itself (process ${child}), such as a git hook or a setup script, not a person's terminal`
}

const detached = (pid: number, at: number): string =>
  at === pid
    ? `the orca CLI on this host, detached from the shell that started it (process ${pid})`
    : `the orca CLI on this host, run by process ${at}, which was detached from what started it with no terminal or login above it (the CLI is process ${pid})`

/** The agent above the orca CLI that runs as `pid`, in words; null when none is. Reads from the CLI
 *  up to the shell of an Orca terminal, or this host's own process, whichever comes first; the host's
 *  own child is the host's program, not a person's (BAD-1863). BAD-1821:
 *  a process below every terminal or login whose parent is gone (adopted by init, systemd or
 *  launchd) is an agent's background shell, at any step, not only the CLI's own parent. */
export async function forkCallerProcessAgent(pid: number): Promise<string | null> {
  const read = forkCallerProcessReader()
  if (!read || pid === process.pid) {
    return null
  }
  const paneRoots = new Map<number, string>()
  for (const pty of listRegisteredPtys()) {
    if (pty.pid !== null) {
      paneRoots.set(pty.pid, pty.ptyId)
    }
  }
  let current = pid
  let below = pid
  let belowRow: CallerProcess | null = null
  let hosted = false
  const seen = new Set<number>()
  // BAD-1871: the processes walked below the pane's shell, one of which an agent may have left there.
  const path: number[] = []
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    if (current <= 1) {
      return hosted ? null : detached(pid, below)
    }
    // BAD-1863: the host's own child runs for the host (a precheck, a git hook, a setup script),
    // not for a person, unless a terminal program it opened came first.
    if (current === process.pid) {
      return hosted ? null : hostStarted(below)
    }
    if (seen.has(current)) {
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
      if (hop === 0) {
        return `the orca CLI on this host, which named process ${pid} and no such process runs`
      }
      // A parent that went away under the walk left its child to an adopter.
      return hosted ? null : detached(pid, below)
    }
    const name = row.executable ?? executableName(row.command)
    if (!hosted && hop > 0 && (ADOPTERS.has(name) || ADOPTERS.has(executableName(row.command)))) {
      return detached(pid, below)
    }
    const agent = recognizeAgentProcessFromCommandLine(row.command, {
      includeHeadlessOneShot: true
    })
    if (agent) {
      return `an agent (the orca CLI runs under ${agent.processName}, process ${current})`
    }
    const pane = paneRoots.get(current) ?? (await forkPaneNotRegistered(current))
    if (pane !== undefined) {
      // BAD-1825: a pane an agent typed into, or started with a command, is not the person's.
      const typedBy = await forkPaneAgentTyped(pane, path)
      return typedBy
        ? `the orca CLI in an Orca terminal where ${typedBy} typed (its shell is process ${current})`
        : null
    }
    // BAD-1874: an ssh login with no terminal below it is a command sent over ssh, which any key
    // can send (an agent elsewhere, or `ssh localhost`); a person's login has a terminal.
    if (!hosted && hop > 0 && forkIsSshLogin(name) && !belowRow?.terminal) {
      return `the orca CLI in a command sent over ssh with no terminal (process ${current}); run it in an interactive login, or with ssh -t, to answer as a person`
    }
    // BAD-1821: the CLI itself (hop 0) holds no terminal, whatever it runs as: on a packaged macOS
    // build it is a program inside an .app, which would otherwise read as a person's from the start.
    hosted ||= hop > 0 && forkIsTerminalHost(name, row.command, platformSlot ?? process.platform)
    path.push(current)
    belowRow = row
    below = current
    current = row.ppid
  }
  return null
}
