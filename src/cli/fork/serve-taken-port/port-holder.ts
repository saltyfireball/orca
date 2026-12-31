// BAD-2335: which program listens on a port of this computer.
import { readFile, readlink } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { listProcSocketHolders } from '#shared/process-observation/linux-proc-socket-holders'

export type PortHolder = { pid: number; program: string }

const LISTEN = '0A'
const LOOKUP_MS = 5_000
const WILDCARDS = new Set(['', '*', '0.0.0.0', '::', '[::]'])

/** A listener on another single address does not stop ours. */
function blocks(host: string, ours: string): boolean {
  return host === ours || WILDCARDS.has(host) || WILDCARDS.has(ours)
}

/** The address of a /proc/net/tcp row; an IPv6 one that is neither a wildcard nor IPv4 stays hex. */
function procHost(hex: string): string {
  if (/^0+$/.test(hex)) {
    return '0.0.0.0'
  }
  const v4 = hex.length === 8 ? hex : /^0{16}FFFF0000(.{8})$/i.exec(hex)?.[1]
  return v4 ? [...Buffer.from(v4, 'hex')].toReversed().join('.') : hex
}

/** Inodes of the listeners in a /proc/net/tcp table that keep `host` from `port`. */
function blockingInodes(table: string, port: number, host: string): number[] {
  return table.split('\n').flatMap((line) => {
    const [, local = '', , state, , , , , , inode] = line.trim().split(/\s+/)
    const [address = '', portHex = ''] = local.split(':')
    return state === LISTEN &&
      Number.parseInt(portHex, 16) === port &&
      blocks(procHost(address), host)
      ? [Number(inode)]
      : []
  })
}

async function linuxHolder(port: number, host: string): Promise<PortHolder | null> {
  const tables = await Promise.all(
    ['/proc/net/tcp', '/proc/net/tcp6'].map((path) => readFile(path, 'utf8').catch(() => ''))
  )
  const inodes = tables.flatMap((table) => blockingInodes(table, port, host))
  if (inodes.length === 0) {
    return null
  }
  const deadline = performance.now() + LOOKUP_MS
  const listing = await listProcSocketHolders(inodes, deadline, () => false)
  const pid = typeof listing === 'string' ? 0 : Number(/^(\d+) socket:/m.exec(listing.stdout)?.[1])
  if (!pid) {
    return null
  }
  const program =
    (await readlink(`/proc/${pid}/exe`).catch(() => null)) ??
    (await readFile(`/proc/${pid}/comm`, 'utf8').catch(() => 'unknown program'))
  return { pid, program: program.replace(/ \(deleted\)$/, '').trim() }
}

async function darwinHolder(port: number, host: string): Promise<PortHolder | null> {
  const { stdout } = await runProcess({
    program: '/usr/sbin/lsof',
    args: ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpn'],
    timeoutMs: LOOKUP_MS
  })
  let pid: number | null = null
  for (const line of stdout.split('\n')) {
    if (line.startsWith('p')) {
      pid = Number(line.slice(1))
    } else if (pid && line.startsWith('n') && blocks(line.slice(1, line.lastIndexOf(':')), host)) {
      const { stdout: name } = await runProcess({
        program: '/bin/ps',
        args: ['-o', 'comm=', '-p', String(pid)],
        timeoutMs: LOOKUP_MS
      })
      return { pid, program: name.trim() || 'unknown program' }
    }
  }
  return null
}

/** Null when nothing listens there, or it belongs to another user and this one may not see it. */
export async function readPortHolder(port: number, host: string): Promise<PortHolder | null> {
  const read =
    process.platform === 'linux' ? linuxHolder : process.platform === 'darwin' ? darwinHolder : null
  return (await read?.(port, host).catch(() => null)) ?? null
}

export function describePortHolder(holder: PortHolder | null): string {
  return holder
    ? `${holder.program} (pid ${holder.pid})`
    : 'a program this user cannot see (another user runs it)'
}
