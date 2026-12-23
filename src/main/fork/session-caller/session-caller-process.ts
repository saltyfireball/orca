// BAD-1132 (FORK.md "A chat is named only from its own process"): the orca CLI names its chat from
// ORCA_AGENT_SESSION_ID, which any process can set to another chat's id. The host knows the process
// each chat's agent runs as and the process the kernel names as the socket's peer, so it reads which
// chat's agent the CLI runs below. Only a different chat found there refuses; where nothing is found
// the id is taken as before and one log line says why.
// Keep electron out of this file: orcad loads it.
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import { forkCallerSpawnTokenIn } from '../../../shared/fork/caller-spawn-token'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as CODES } from '../../../shared/orchestration/orchestration-session-caller-codes'
import { listRegisteredPtys } from '../../memory/pty-registry'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  PROCESS_START_TIME_TOLERANCE_MS,
  readProcessStartTimeMs
} from '../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'
import type { RpcRequest } from '../../runtime/rpc/core'
import type { RpcDispatchStreamingOptions } from '../../runtime/rpc/dispatch/dispatcher-stream-options'
import { forkCallerProcessReader } from '../pairing-person/caller-process-tree'
import { forkToolTokenChatOf } from './tool-token-callers'

type Transport = Pick<RpcDispatchStreamingOptions, 'forkSocketPeerPid'>

const MAX_HOPS = 64
const MAX_LOGGED = 1000

/** /clear gives a conversation a new record; its commands may still name the one before. */
function sameChat(a: string, b: string): boolean {
  const root = (id: string) => (isOrcaSessionId(id) ? canonicalOrcaSessionId(id) : id)
  return a === b || root(a) === root(b)
}

function leaseHolders(): AgentSessionRecord[] {
  return getStructuredAgentSessionHost()?.deps.store.listLeaseHolders() ?? []
}

/** The process a live chat's agent runs as; a lease left by an earlier run proves nothing yet. */
function agentPid({ lease }: AgentSessionRecord): number | null {
  return lease.ownerProcess && lease.claimStatus === 'live' && !lease.unreconciled
    ? lease.ownerProcess.pid
    : null
}

/** False when the recorded process is gone and its id now names another one, or that is unknown. */
async function stillThatProcess({ lease }: AgentSessionRecord): Promise<boolean> {
  const owner = lease.ownerProcess
  if (!owner || owner.processStartTimeMs === null) {
    // A shared Codex server records no start time; its live lease is what vouches for it.
    return owner !== null
  }
  const now = await readProcessStartTimeMs(owner.pid)
  return now !== null && Math.abs(now - owner.processStartTimeMs) <= PROCESS_START_TIME_TOLERANCE_MS
}

type Walk = { path: number[]; ended: string }

/** The processes from `pid` up to a terminal pane's shell, this host or the top, nearest first. */
async function walkUp(pid: number, stopAt: number | null): Promise<Walk> {
  const read = forkCallerProcessReader()
  const path: number[] = []
  if (!read) {
    return { path, ended: 'this host cannot read process trees' }
  }
  const panes = new Set(listRegisteredPtys().map((pty) => pty.pid))
  let current = pid
  while (path.length < MAX_HOPS && !path.includes(current)) {
    if (current <= 1) {
      return { path, ended: 'it was detached from what started it' }
    }
    if (current === process.pid) {
      return { path, ended: 'this host itself started it' }
    }
    path.push(current)
    if (current === stopAt) {
      break
    }
    if (panes.has(current)) {
      return { path, ended: 'it runs in an Orca terminal' }
    }
    const row = await read(current).catch(() => undefined)
    if (!row) {
      return {
        path,
        ended: row === null ? 'a process above it is gone' : 'its process could not be read'
      }
    }
    current = row.ppid
  }
  return { path, ended: 'no chat was found above it' }
}

type Ownership = { other: string; how: string } | { unknown: string } | 'own'

async function ownershipOf(
  claimed: AgentSessionRecord,
  request: RpcRequest,
  transport: Transport | undefined
): Promise<Ownership> {
  if (!forkCallerProcessReader()) {
    return { unknown: 'this host cannot read process trees' }
  }
  if (!transport?.forkSocketPeerPid) {
    return { unknown: 'the call did not come over the local socket' }
  }
  const peer = await transport.forkSocketPeerPid()
  if (peer === null) {
    return { unknown: 'the process that connected could not be read' }
  }
  const traded = await forkToolTokenChatOf(peer)
  if (traded && sameChat(traded, claimed.sessionId)) {
    return 'own'
  }
  const own = agentPid(claimed)
  const { path, ended } = await walkUp(peer, own)
  const reached = own !== null && path.at(-1) === own
  const token = forkCallerSpawnTokenIn(request)
  if (reached && (!token || token === claimed.lease.ownerProcess?.spawnToken)) {
    return 'own'
  }
  const others = leaseHolders().filter((record) => !sameChat(record.sessionId, claimed.sessionId))
  const holderOfToken = token
    ? others.find(
        ({ lease }) =>
          lease.ownerProcess?.spawnToken === token || lease.reservedSpawnToken === token
      )
    : undefined
  if (reached) {
    // One server process runs several chats: only the token tells its chats' commands apart.
    return holderOfToken && agentPid(holderOfToken) === own
      ? { other: holderOfToken.sessionId, how: `process ${peer} was started by it` }
      : 'own'
  }
  for (const pid of path) {
    const here = others.filter((record) => agentPid(record) === pid)
    const other = here.find((record) => record === holderOfToken) ?? here[0]
    if (other && (await stillThatProcess(other))) {
      return {
        other: other.sessionId,
        how: `process ${peer} runs under its agent, process ${pid}`
      }
    }
  }
  return holderOfToken && token !== claimed.lease.ownerProcess?.spawnToken
    ? { other: holderOfToken.sessionId, how: `process ${peer} was started by it` }
    : { unknown: ended }
}

const logged = new Set<string>()

function logTakenAsNamed(sessionId: string, method: string, why: string): void {
  const key = `${sessionId}\n${why.replace(/\d+/g, '')}`
  if (logged.has(key)) {
    return
  }
  if (logged.size >= MAX_LOGGED) {
    logged.clear()
  }
  logged.add(key)
  console.log(
    `[session-caller] took a caller of ${method} as chat ${sessionId} by its own word: ${why} (said once per chat and reason)`
  )
}

/** Throws when the calling process belongs to a chat other than `sessionId`, which it names. */
export async function forkRequireSessionCallerProcess(
  sessionId: OrcaSessionId,
  record: AgentSessionRecord,
  request: RpcRequest,
  transport: Transport | undefined
): Promise<void> {
  const ownership = await ownershipOf(record, request, transport)
  if (ownership === 'own') {
    return
  }
  if ('unknown' in ownership) {
    logTakenAsNamed(sessionId, request.method, ownership.unknown)
    return
  }
  console.warn(
    `[session-caller] refused ${request.method}: it named chat ${sessionId} from chat ${ownership.other} (${ownership.how})`
  )
  throw new OrchestrationError(
    CODES.otherChat,
    `Refused: an agent acts only as its own bot and chat. This command runs in chat ${ownership.other} but names chat ${sessionId}. Run it without changing ORCA_AGENT_SESSION_ID. No effects were applied.`,
    { effectsApplied: false }
  )
}
