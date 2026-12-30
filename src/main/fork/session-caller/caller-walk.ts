// BAD-1132, BAD-2107, BAD-2115 (FORK.md "A chat is named only from its own process"): the walk from a
// caller's process up to what it runs in, and the live chats it can meet on the way.
// Keep electron out of this file: orcad loads it.
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { recognizeAgentProcessFromCommandLine } from '../../../shared/agent-status/process/agent-process-recognition'
import { listRegisteredPtys } from '../../memory/pty-registry'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  PROCESS_START_TIME_TOLERANCE_MS,
  readProcessStartTimeMs
} from '../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { forkCallerProcessReader } from '../pairing-person/caller-process-tree'
import { forkPaneNotRegistered } from '../pairing-person/terminal-agent-typed'

const MAX_HOPS = 64

/** /clear gives a conversation a new record; its commands may still name the one before. */
export function sameChat(a: string, b: string): boolean {
  const root = (id: string) => (isOrcaSessionId(id) ? canonicalOrcaSessionId(id) : id)
  return a === b || root(a) === root(b)
}

export function leaseHolders(): AgentSessionRecord[] {
  return getStructuredAgentSessionHost()?.deps.store.listLeaseHolders() ?? []
}

/** The process a live chat's agent runs as; a lease left by an earlier run proves nothing yet. */
export function agentPid({ lease }: AgentSessionRecord): number | null {
  return lease.ownerProcess && lease.claimStatus === 'live' && !lease.unreconciled
    ? lease.ownerProcess.pid
    : null
}

/** False when the recorded process is gone and its id now names another one, or that is unknown. */
export async function stillThatProcess({ lease }: AgentSessionRecord): Promise<boolean> {
  const owner = lease.ownerProcess
  if (!owner || owner.processStartTimeMs === null) {
    // A shared Codex server records no start time; its live lease is what vouches for it.
    return owner !== null
  }
  const now = await readProcessStartTimeMs(owner.pid)
  return now !== null && Math.abs(now - owner.processStartTimeMs) <= PROCESS_START_TIME_TOLERANCE_MS
}

/** `agent`: the first agent program found on the way up; `ptyId`: the terminal pane it ended at. */
export type Walk = { path: number[]; ended: string; agent: string | null; ptyId?: string }

/** The processes from `pid` up to a terminal pane's shell, this host or the top, nearest first. */
export async function walkUp(pid: number, stopAt: number | null): Promise<Walk> {
  const read = forkCallerProcessReader()
  const path: number[] = []
  if (!read) {
    return { path, ended: 'this host cannot read process trees', agent: null }
  }
  const panes = new Map(listRegisteredPtys().map((pty) => [pty.pid, pty.ptyId]))
  let agent: string | null = null
  let current = pid
  while (path.length < MAX_HOPS && !path.includes(current)) {
    if (current <= 1) {
      return { path, ended: 'it was detached from what started it', agent }
    }
    if (current === process.pid) {
      // An agent this host started and no live chat holds may be a chat that is still starting.
      return { path, ended: 'this host itself started it', agent: null }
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
    const ptyId = panes.get(current) ?? (await forkPaneNotRegistered(current))
    if (ptyId !== undefined) {
      return { path, ended: 'it runs in an Orca terminal', agent, ptyId }
    }
    if (!row) {
      return {
        path,
        ended: row === null ? 'a process above it is gone' : 'its process could not be read',
        agent
      }
    }
    current = row.ppid
  }
  return { path, ended: 'no chat was found above it', agent }
}

/** The chat that `token` was given to at its start, live or starting. */
export function holderOf(
  token: string | null | undefined,
  records: AgentSessionRecord[]
): AgentSessionRecord | undefined {
  return token
    ? records.find(
        ({ lease }) =>
          lease.ownerProcess?.spawnToken === token || lease.reservedSpawnToken === token
      )
    : undefined
}

/** Whether the walk met the chat's own agent all the same: its lease is not taken over by this run
 *  yet, or a /clear moved it to the conversation's new record. */
export function metOwnAgent(claimed: AgentSessionRecord, path: number[]): boolean {
  return [claimed, ...leaseHolders()].some(
    ({ sessionId, lease }) =>
      lease.ownerProcess !== null &&
      path.includes(lease.ownerProcess.pid) &&
      sameChat(sessionId, claimed.sessionId)
  )
}
