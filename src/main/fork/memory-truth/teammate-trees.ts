// BAD-1678: a teammate's terminals and chats in the fork's memory truth, as whole trees in the fork's
// own metric, grouped by the teammate upstream's teammates section names.
import type { MemorySnapshot } from '../../../shared/diagnostics/process-stats-types'
import type { ForkSessionMemory, ForkTeammateMemory } from '../../../shared/fork/memory-truth'
import type { ForkAttributedSession } from './attribution'

export function toSessionMemory(session: ForkAttributedSession): ForkSessionMemory {
  return {
    kind: session.kind,
    sessionId: session.sessionId,
    provider: session.provider,
    pid: session.pid,
    memory: session.memory,
    cpu: session.cpu,
    processCount: session.processCount,
    orphanCount: session.orphanCount,
    breakdown: session.breakdown
  }
}

/** Teammates' trees as the fork measures them (BAD-1678), grouped by the teammate upstream's section
 *  names: a chat by its session, a terminal by its shell's pid. Upstream's own sum is per live
 *  subtree in its own metric (RSS where the fork reads PSS), so adding it to the whole-tree figures
 *  counted shared pages twice and left reparented processes out; these are the same trees the fork
 *  claimed for them, each process in one tree only. */
export function groupForkTeammates(
  sessions: readonly ForkAttributedSession[],
  upstream: MemorySnapshot['teammates']
): ForkTeammateMemory[] {
  const owner = (session: ForkAttributedSession) =>
    upstream?.find((teammate) =>
      session.kind === 'chat'
        ? teammate.chats?.some((chat) => chat.agentSessionId === session.sessionId)
        : teammate.sessions.some((row) => row.pid === session.pid)
    )
  const byId = new Map<string, ForkTeammateMemory>()
  for (const session of sessions) {
    const named = owner(session)
    const id = named?.teammateId ?? ''
    let group = byId.get(id)
    if (!group) {
      group = { teammateId: id, name: named?.name ?? '', memory: 0, cpu: 0, sessions: [] }
      byId.set(id, group)
    }
    const row = toSessionMemory(session)
    group.memory += row.memory
    group.cpu += row.cpu
    group.sessions.push(row)
  }
  const groups = [...byId.values()].sort((a, b) => b.memory - a.memory)
  for (const group of groups) {
    group.sessions.sort((a, b) => b.memory - a.memory)
  }
  return groups
}

/** Upstream's teammates rows take the fork's whole-tree numbers, as its worktree rows do. */
export function upgradeTeammateRows(
  snapshot: MemorySnapshot,
  teammates: readonly ForkTeammateMemory[]
): void {
  for (const row of snapshot.teammates ?? []) {
    const group = teammates.find((teammate) => teammate.teammateId === row.teammateId)
    if (!group) {
      continue
    }
    row.memory = group.memory
    row.cpu = group.cpu
    for (const session of group.sessions) {
      const terminal =
        session.kind === 'terminal' ? row.sessions.find((r) => r.pid === session.pid) : undefined
      const chat =
        session.kind === 'chat'
          ? row.chats?.find((c) => c.agentSessionId === session.sessionId)
          : undefined
      for (const target of [terminal, chat]) {
        if (target) {
          target.memory = session.memory
          target.cpu = session.cpu
        }
      }
    }
  }
}
