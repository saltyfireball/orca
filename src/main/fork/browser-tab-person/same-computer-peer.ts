// BAD-2240: a chat of this computer can name it as a paired one (--environment with its own saved
// name, or its own pairing code). The call then comes over the network, as another computer's does,
// so the process at the other end of a connection from this computer is read from the system.
// Keep electron out of this file: orcad loads it.
import { readFile } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { parseProcNetTcpEndpoint, parseProcNetTcpRows } from '../../ports/linux-proc-net-tcp-rows'
import { resolveLinuxSocketOwners } from '../../ports/linux-socket-owners'
import { forkCallerProcessReader } from '../pairing-person/caller-process-tree'
import type { RpcCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import type { RpcContext } from '../../runtime/rpc/core'
import type { AuthenticatedMobileSocket } from '../../runtime/rpc/mobile/mobile-socket-wiring'

// What carries another computer's connection here: it is that computer's call, not this one's.
const TUNNELS = new Set(['sshd', 'sshd-session', 'ssh', 'autossh', 'tailscaled', 'cloudflared'])

/** What a paired computer's call carries when its connection comes from this computer. A teammate's or
 *  a phone's carries nothing: their own limits hold. */
export function forkSameComputerPeer(
  socket: AuthenticatedMobileSocket | undefined,
  scope: RpcCallerScope
): Pick<RpcContext, 'forkSameComputerPort'> {
  const transport = socket?.transport
  return scope.kind === 'runtime-paired' &&
    transport?.transport === 'direct' &&
    transport.forkSameComputerPort !== undefined
    ? { forkSameComputerPort: transport.forkSameComputerPort }
    : {}
}

async function linuxPeer(port: number): Promise<number | null> {
  const tables = await Promise.all(
    ['/proc/net/tcp', '/proc/net/tcp6'].map((path) => readFile(path, 'utf8').catch(() => ''))
  )
  const row = tables
    .flatMap((table) => parseProcNetTcpRows(table))
    .find(
      ({ localAddress, inode }) =>
        inode !== 0 && parseProcNetTcpEndpoint(localAddress)?.port === port
    )
  return row
    ? ((await resolveLinuxSocketOwners(new Set([row.inode]), { requireExact: true })).get(
        row.inode
      ) ?? null)
    : null
}

/** `lsof -F pn` prints both ends of the connection; the peer's is the one whose own port is `port`. */
function parseLsofPeer(output: string, port: number): number | null {
  let pid: number | null = null
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) {
      pid = Number(line.slice(1))
    } else if (line.startsWith('n') && line.split('->')[0]?.endsWith(`:${port}`)) {
      return pid
    }
  }
  return null
}

async function darwinPeer(port: number): Promise<number | null> {
  const { stdout } = await runProcess({
    program: '/usr/sbin/lsof',
    args: ['-nP', `-iTCP:${port}`, '-sTCP:ESTABLISHED', '-Fpn'],
    timeoutMs: 5_000
  })
  return parseLsofPeer(stdout, port)
}

function readPeer(port: number): Promise<number | null> {
  return process.platform === 'linux'
    ? linuxPeer(port)
    : process.platform === 'darwin'
      ? darwinPeer(port)
      : Promise.resolve(null)
}

/** A paired call that a process of this computer made, as that process's own local call; null when it
 *  comes from another computer, or that cannot be read here (Windows, a tunnel another user runs). */
export async function forkAsLocalCall(ctx: RpcContext): Promise<RpcContext | null> {
  const port = ctx.forkSameComputerPort
  if (port === undefined) {
    return null
  }
  const pid = await readPeer(port).catch(() => null)
  const row = pid === null ? null : await forkCallerProcessReader()?.(pid).catch(() => null)
  if (pid === null || !row) {
    return null
  }
  const program = row.executable ?? row.command.split(/\s+/)[0]?.split('/').pop() ?? ''
  if (TUNNELS.has(program.replace(/:$/, ''))) {
    return null
  }
  return {
    ...ctx,
    caller: { kind: 'local-cli' },
    forkSocketCallerPid: pid,
    forkSocketPeerPid: async () => pid,
    forkCallerSpawnToken: null
  }
}
