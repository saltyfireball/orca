// BAD-1132 (FORK.md "A chat is named only from its own process"): the orca CLI names its chat from
// ORCA_AGENT_SESSION_ID, which any process can set to another chat's id. The host knows the process
// each chat's agent runs as and the process the kernel names as the socket's peer, so it reads which
// chat's agent the CLI runs below. Only a different chat found there refuses; where nothing is found
// the id is taken as before and one log line says why.
// BAD-2107: a walk that ends at an Orca terminal also refuses when an agent runs there and the named
// chat is not that agent: an agent program below the pane's shell, or a pane mark (BAD-1862) made by
// an agent known to be another chat or none.
// Keep electron out of this file: orcad loads it.
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import { forkCallerSpawnTokenIn } from '../../../shared/fork/caller-spawn-token'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as CODES } from '../../../shared/orchestration/orchestration-session-caller-codes'
import { recognizeAgentProcessFromCommandLine } from '../../../shared/agent-status/process/agent-process-recognition'
import { listRegisteredPtys } from '../../memory/pty-registry'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  PROCESS_START_TIME_TOLERANCE_MS,
  readProcessStartTimeMs
} from '../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { conversationRecordReader } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { lookupOrcaAgentSession } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'
import type { RpcContext, RpcRequest } from '../../runtime/rpc/core'
import type { RpcDispatchStreamingOptions } from '../../runtime/rpc/dispatch/dispatcher-stream-options'
import { forkCallerProcessReader } from '../pairing-person/caller-process-tree'
import { forkPaneAgentMark } from '../pairing-person/terminal-agent-typed'
import { forkToolTokenChatOf } from './tool-token-callers'

type Transport = Pick<RpcDispatchStreamingOptions, 'forkSocketPeerPid' | 'forkCallerSpawnToken'>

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

/** The terminal pane a walk ended at, and the agent program found between it and the caller. */
type WalkedPane = { ptyId: string; agent: string | null }
type Walk = { path: number[]; ended: string; pane?: WalkedPane }

/** The processes from `pid` up to a terminal pane's shell, this host or the top, nearest first. */
async function walkUp(pid: number, stopAt: number | null): Promise<Walk> {
  const read = forkCallerProcessReader()
  const path: number[] = []
  if (!read) {
    return { path, ended: 'this host cannot read process trees' }
  }
  const panes = new Map(listRegisteredPtys().map((pty) => [pty.pid, pty.ptyId]))
  let agent: string | null = null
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
    const row = await read(current).catch(() => undefined)
    const program = recognizeAgentProcessFromCommandLine(row?.command, {
      includeHeadlessOneShot: true
    })
    agent ??= program && `${program.processName}, process ${current}`
    const ptyId = panes.get(current)
    if (ptyId !== undefined) {
      return { path, ended: 'it runs in an Orca terminal', pane: { ptyId, agent } }
    }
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

/** `other`: where the caller runs instead, in words. */
type Elsewhere = { other: string; how: string }
type Ownership = Elsewhere | { unknown: string } | 'own'

/** Whether a caller in a terminal pane may be the named chat: not when an agent that is not that chat
 *  is known to run there. */
async function paneOwnership(
  claimed: AgentSessionRecord,
  pane: WalkedPane,
  path: number[],
  ended: string
): Promise<Ownership> {
  const owner = claimed.lease.ownerProcess?.pid
  if (owner !== undefined && path.includes(owner)) {
    // Its own agent, whose lease this run has not taken over yet.
    return { unknown: ended }
  }
  const other = 'an Orca terminal where another agent works'
  if (pane.agent) {
    return { other, how: `it runs under ${pane.agent}, in terminal ${pane.ptyId}` }
  }
  const mark = await forkPaneAgentMark(pane.ptyId, path.slice(0, -1))
  if (!mark) {
    return { unknown: ended }
  }
  if (mark.chat === undefined) {
    return { unknown: `${ended} that an agent used, and nothing says which chat that agent is` }
  }
  return mark.chat !== null && sameChat(mark.chat, claimed.sessionId)
    ? 'own'
    : { other, how: `${mark.by} started or typed in terminal ${pane.ptyId}` }
}

async function ownershipOf(
  claimed: AgentSessionRecord,
  token: string | null,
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
  const { path, ended, pane } = await walkUp(peer, own)
  const reached = own !== null && path.at(-1) === own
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
      ? { other: `chat ${holderOfToken.sessionId}`, how: `process ${peer} was started by it` }
      : 'own'
  }
  for (const pid of path) {
    const here = others.filter((record) => agentPid(record) === pid)
    const other = here.find((record) => record === holderOfToken) ?? here[0]
    if (other && (await stillThatProcess(other))) {
      return {
        other: `chat ${other.sessionId}`,
        how: `process ${peer} runs under its agent, process ${pid}`
      }
    }
  }
  if (holderOfToken && token !== claimed.lease.ownerProcess?.spawnToken) {
    return { other: `chat ${holderOfToken.sessionId}`, how: `process ${peer} was started by it` }
  }
  return pane ? paneOwnership(claimed, pane, path, ended) : { unknown: ended }
}

/** The chat of this host an agent caller is: null when it is known to be none (an agent in a terminal
 *  or on a paired computer), undefined when that cannot be told. */
export async function forkChatOfCaller(
  ctx: Pick<RpcContext, 'caller'> & Transport
): Promise<string | null | undefined> {
  if (ctx.caller?.kind === 'paired-device') {
    return null
  }
  const peer = await ctx.forkSocketPeerPid?.()
  if (!peer) {
    return undefined
  }
  const traded = await forkToolTokenChatOf(peer)
  if (traded) {
    return traded
  }
  const { path, pane } = await walkUp(peer, null)
  const token = ctx.forkCallerSpawnToken
  for (const pid of path) {
    const here = leaseHolders().filter((record) => agentPid(record) === pid)
    // One server process runs several chats: only the token tells its chats' commands apart.
    const chat =
      here.length === 1
        ? here[0]
        : here.find(({ lease }) => token && lease.ownerProcess?.spawnToken === token)
    if (chat && (await stillThatProcess(chat))) {
      return chat.sessionId
    }
    if (here.length > 1) {
      return undefined
    }
  }
  if (!pane) {
    return undefined
  }
  return pane.agent ? null : (await forkPaneAgentMark(pane.ptyId, path.slice(0, -1)))?.chat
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

/** Where the calling process runs when that is known not to be chat `record`, which it names; null when
 *  it is that chat or cannot be told (logged). */
async function namedFromElsewhere(
  record: AgentSessionRecord,
  method: string,
  token: string | null,
  transport: Transport | undefined
): Promise<string | null> {
  const { sessionId } = record
  const ownership = await ownershipOf(record, token, transport)
  if (ownership === 'own') {
    return null
  }
  if ('unknown' in ownership) {
    logTakenAsNamed(sessionId, method, ownership.unknown)
    return null
  }
  console.warn(
    `[session-caller] refused ${method}: it named chat ${sessionId} from ${ownership.other} (${ownership.how})`
  )
  return ownership.other
}

/** Throws when the calling process belongs to a chat other than `sessionId`, which it names. */
export async function forkRequireSessionCallerProcess(
  sessionId: OrcaSessionId,
  record: AgentSessionRecord,
  request: RpcRequest,
  transport: Transport | undefined
): Promise<void> {
  const token = forkCallerSpawnTokenIn(request)
  const elsewhere = await namedFromElsewhere(record, request.method, token, transport)
  if (elsewhere) {
    throw otherChat(elsewhere, sessionId)
  }
}

function otherChat(elsewhere: string, sessionId: string): OrchestrationError {
  return new OrchestrationError(
    CODES.otherChat,
    `Refused: an agent acts only as its own bot and chat. This command runs in ${elsewhere} but names chat ${sessionId}. Run it without changing ORCA_AGENT_SESSION_ID. No effects were applied.`,
    { effectsApplied: false }
  )
}

/** BAD-2107: the same check for a handler whose params name the calling chat. False only when the
 *  local CLI that called is known to run elsewhere; an id this host has no chat for is the handler's. */
export async function forkNamedChatMayCall(
  ctx: Pick<RpcContext, 'caller'> & Transport,
  sessionId: string,
  method: string
): Promise<boolean> {
  return (await elsewhereOfNamed(ctx, sessionId, method)) === null
}

/** `forkNamedChatMayCall`, throwing the refusal. */
export async function forkRequireNamedChat(
  ctx: Pick<RpcContext, 'caller'> & Transport,
  sessionId: string,
  method: string
): Promise<void> {
  const elsewhere = await elsewhereOfNamed(ctx, sessionId, method)
  if (elsewhere) {
    throw otherChat(elsewhere, sessionId)
  }
}

async function elsewhereOfNamed(
  ctx: Pick<RpcContext, 'caller'> & Transport,
  sessionId: string,
  method: string
): Promise<string | null> {
  const store = getStructuredAgentSessionHost()?.deps.store
  if (!store || ctx.caller?.kind !== 'local-cli') {
    return null
  }
  const found = lookupOrcaAgentSession(conversationRecordReader(store), sessionId)
  const record = found.kind === 'found' ? store.getRecord(found.record.sessionId) : null
  return record ? namedFromElsewhere(record, method, ctx.forkCallerSpawnToken ?? null, ctx) : null
}
