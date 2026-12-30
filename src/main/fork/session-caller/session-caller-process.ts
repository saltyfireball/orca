// BAD-1132 (FORK.md "A chat is named only from its own process"): the orca CLI names its chat from
// ORCA_AGENT_SESSION_ID, which any process can set to another chat's id. The host knows the process
// each chat's agent runs as and the process the kernel names as the socket's peer, so it reads which
// chat's agent the CLI runs below. Only a different chat found there refuses; where nothing is found
// the id is taken as before and one log line says why.
// BAD-2107: a walk that ends at an Orca terminal also refuses when an agent runs there and the named
// chat is not that agent: an agent program below the pane's shell, or a pane mark (BAD-1862) made by
// an agent known to be another chat or none.
// BAD-2115: so does one that ends anywhere else (tmux, setsid, another terminal program, an ssh login)
// below an agent program that is not the named chat's and holds no spawn token. BAD-2142: or holds one
// that was never the named chat's.
// Keep electron out of this file: orcad loads it.
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { OrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { forkCallerSpawnTokenIn } from '../../../shared/fork/caller-spawn-token'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as CODES } from '../../../shared/orchestration/orchestration-session-caller-codes'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { conversationRecordReader } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { lookupOrcaAgentSession } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { OrchestrationError } from '../../runtime/orchestration/orchestration-error'
import type { RpcContext, RpcRequest } from '../../runtime/rpc/core'
import type { RpcDispatchStreamingOptions } from '../../runtime/rpc/dispatch/dispatcher-stream-options'
import { forkCallerProcessReader } from '../pairing-person/caller-process-tree'
import { FORK_TYPIST_PENDING } from '../pairing-person/pane-held-owners'
import { forkPaneAgentMark } from '../pairing-person/terminal-agent-typed'
import {
  agentPid,
  holderOf,
  leaseHolders,
  metOwnAgent,
  sameChat,
  stillThatProcess,
  walkUp,
  type Walk
} from './caller-walk'
import { forkChatGivenToken } from './given-spawn-tokens'
import { forkTokenFromBeforeKept } from './token-before-kept'
import { forkToolTokenChatOf } from './tool-token-callers'

type Transport = Pick<RpcDispatchStreamingOptions, 'forkSocketPeerPid' | 'forkCallerSpawnToken'>

const MAX_LOGGED = 1000

/** `other`: where the caller runs instead, in words. */
type Elsewhere = { other: string; how: string }
type Ownership = Elsewhere | { unknown: string } | 'own'

/** Whether a caller in a terminal pane may be the named chat: not when an agent that is not that chat
 *  is known to run there. */
async function paneOwnership(
  claimed: AgentSessionRecord,
  { path, ended, agent }: Walk,
  ptyId: string
): Promise<Ownership> {
  const other = 'an Orca terminal where another agent works'
  if (agent) {
    return { other, how: `it runs under ${agent}, in terminal ${ptyId}` }
  }
  const mark = await forkPaneAgentMark(ptyId, path.slice(0, -1))
  if (!mark) {
    return { unknown: ended }
  }
  if (mark.by === FORK_TYPIST_PENDING.by) {
    const pending = 'an Orca terminal where it is not known yet who typed last (try again shortly)'
    return { other: pending, how: `${mark.by} typed in terminal ${ptyId}` }
  }
  if (mark.chat === undefined) {
    return { unknown: `${ended} that an agent used, and nothing says which chat that agent is` }
  }
  return mark.chat !== null && sameChat(mark.chat, claimed.sessionId)
    ? 'own'
    : { other, how: `${mark.by} started or typed in terminal ${ptyId}` }
}

/** BAD-2142: whose start `token` is from, when no live chat holds it: that chat, 'made-up' when this
 *  host never gave it out, 'before' when a process of `path` may have it from before tokens were kept. */
async function pastHolder(
  token: string,
  path: readonly number[]
): Promise<{ chat: string } | 'made-up' | 'before'> {
  const chat = await forkChatGivenToken(token)
  if (chat) {
    return { chat }
  }
  return (await forkTokenFromBeforeKept(path, token)) ? 'before' : 'made-up'
}

/** The same outside Orca's terminals. All that a chat starts holds a spawn token, and the caller of
 *  this has ruled out another live chat's: below an agent it must be one of the named chat's own. */
async function outsideOwnership(
  claimed: AgentSessionRecord,
  { path, ended, agent }: Walk,
  token: string | null
): Promise<Ownership> {
  const outside = "an agent outside Orca's chats"
  if (!token) {
    return agent
      ? { other: outside, how: `it runs under ${agent}, and ${ended}` }
      : { unknown: ended }
  }
  if (token === claimed.lease.ownerProcess?.spawnToken) {
    return { unknown: `${ended}, with the chat's own token` }
  }
  const past = await pastHolder(token, path)
  if (typeof past === 'object') {
    return sameChat(past.chat, claimed.sessionId)
      ? { unknown: `${ended}, with a token of an earlier start of the chat` }
      : { other: `chat ${past.chat}`, how: `an earlier start of that chat was given its token` }
  }
  if (!agent) {
    return { unknown: ended }
  }
  return past === 'before'
    ? { unknown: `${ended}, below an agent that runs since before tokens were kept` }
    : {
        other: outside,
        how: `it runs under ${agent}, ${ended}, and no chat was given the token it sent`
      }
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
  const walk = await walkUp(peer, own)
  const { path } = walk
  const reached = own !== null && path.at(-1) === own
  if (reached && (!token || token === claimed.lease.ownerProcess?.spawnToken)) {
    return 'own'
  }
  const others = leaseHolders().filter((record) => !sameChat(record.sessionId, claimed.sessionId))
  const holderOfToken = holderOf(token, others)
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
  if (metOwnAgent(claimed, path)) {
    return { unknown: walk.ended }
  }
  return walk.ptyId === undefined
    ? outsideOwnership(claimed, walk, token)
    : paneOwnership(claimed, walk, walk.ptyId)
}

/** The chat of this host an agent caller is: null when it is known to be none (an agent in a terminal,
 *  outside Orca or on a paired computer), undefined when that cannot be told. */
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
  const { path, agent, ptyId } = await walkUp(peer, null)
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
  if (ptyId === undefined) {
    const madeUp = agent && (!token || (await pastHolder(token, path)) === 'made-up')
    return madeUp ? null : undefined
  }
  return agent ? null : (await forkPaneAgentMark(ptyId, path.slice(0, -1)))?.chat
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
async function forkRequireNamedChat(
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
  const record = ctx.caller?.kind === 'local-cli' ? recordOfNamed(sessionId) : null
  return record ? namedFromElsewhere(record, method, ctx.forkCallerSpawnToken ?? null, ctx) : null
}

function recordOfNamed(sessionId: string): AgentSessionRecord | null {
  const store = getStructuredAgentSessionHost()?.deps.store
  const found = store && lookupOrcaAgentSession(conversationRecordReader(store), sessionId)
  return found?.kind === 'found' ? store!.getRecord(found.record.sessionId) : null
}

/** BAD-2116: the chat a call is from, whatever it says: the one its process runs in, or whose spawn
 *  token it holds. `named` counts where that cannot be told, and naming a different chat throws. */
export async function forkAskingChat(
  ctx: Pick<RpcContext, 'caller'> & Transport,
  named: string | undefined,
  method: string
): Promise<string | undefined> {
  if (ctx.caller?.kind !== 'local-cli') {
    return named
  }
  if (named && recordOfNamed(named)) {
    await forkRequireNamedChat(ctx, named, method)
    return named
  }
  const chat =
    (await forkChatOfCaller(ctx)) ?? holderOf(ctx.forkCallerSpawnToken, leaseHolders())?.sessionId
  if (named && chat) {
    throw otherChat(`chat ${chat}`, named)
  }
  return named ?? chat
}
