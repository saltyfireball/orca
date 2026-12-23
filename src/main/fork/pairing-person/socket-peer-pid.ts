// BAD-1761 (FORK.md "Pairing and device approval need a person", the process tree): the process
// that connected to this host's runtime socket, read from the connection itself, not from the
// `callerProcessId` the request carries. Node has no call for peer credentials, so a short-lived
// /usr/bin/perl inherits the accepted socket as fd 3 and asks the kernel: SO_PEERCRED on Linux,
// LOCAL_PEERPID on macOS. Any failure is null, which the person check reads as an agent.
// Keep electron out of this file: orcad loads it.
import { spawn } from 'node:child_process'
import type { Socket } from 'node:net'

export type SocketPeerPidRead = (socket: Socket) => Promise<number | null>

const PERL = '/usr/bin/perl'
const READ_TIMEOUT_MS = 3_000
// getsockopt(level, option): Linux SOL_SOCKET=1, SO_PEERCRED=17 (struct ucred, pid first);
// macOS SOL_LOCAL=0, LOCAL_PEERPID=2 (pid_t).
const SOCKOPT: Partial<Record<NodeJS.Platform, string>> = {
  linux: '1,17',
  darwin: '0,2'
}

function perlScript(sockopt: string): string {
  return [
    'open(my $s, "+<&=", 3) or exit 2;',
    `my $v = getsockopt($s, ${sockopt});`,
    'defined $v or exit 3;',
    'print unpack("i", $v);'
  ].join(' ')
}

function readPeerPid(socket: Socket): Promise<number | null> {
  const sockopt = SOCKOPT[process.platform]
  if (!sockopt || socket.destroyed) {
    return Promise.resolve(null)
  }
  return new Promise((resolve) => {
    let out = ''
    let settled = false
    const done = (pid: number | null): void => {
      if (!settled) {
        settled = true
        resolve(pid)
      }
    }
    try {
      const child = spawn(PERL, ['-e', perlScript(sockopt)], {
        stdio: ['ignore', 'pipe', 'ignore', socket],
        timeout: READ_TIMEOUT_MS,
        env: {}
      })
      // BAD-1132: Node pauses a socket it gives a child; unread, the client's hang-up is never seen.
      socket.resume()
      child.stdout?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => {
        out += chunk
      })
      child.once('error', () => done(null))
      child.once('close', (code) => {
        const pid = Number(out.trim())
        done(code === 0 && Number.isSafeInteger(pid) && pid > 1 ? pid : null)
      })
    } catch {
      done(null)
    }
  })
}

let readSlot: SocketPeerPidRead | null = null

/** Tests only: answer the peer process id without asking the kernel. */
export function setForkSocketPeerPidRead(read: SocketPeerPidRead | null): void {
  readSlot = read
}

/** The connecting process of one accepted runtime socket connection, read once and kept. */
export function forkSocketPeerPidReader(socket: Socket): () => Promise<number | null> {
  let read: Promise<number | null> | null = null
  return () => {
    read ??= (readSlot ?? readPeerPid)(socket).catch(() => null)
    return read
  }
}
