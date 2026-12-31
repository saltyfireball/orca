// Agent guards (FORK.md, BAD-679, BAD-766): a Run (a coordinator and its workers) as the usage
// ledger and the worker start notes see it. Keep electron out of this file.
import type { UsageLedgerData } from '../usage-ledger/usage-ledger-model'
import { chatSpend, chatSpendPartial, chatSpendUncounted } from '../usage-ledger/row-spend'
import { cleanUsagePrices, usagePricer } from '../usage-ledger/usage-report'
import { forkUsageLedgerData, forkUsageLedgerSettings } from '../usage-ledger/usage-ledger-service'
import {
  forkAgentQueueRunParent,
  forkAgentQueueRunParentOfFrom
} from '../agent-queue/agent-queue-service'
import { isEquivalentPaneKey } from '../../runtime/orchestration/db/pane-key-match'
import type { DurableRunParent } from './agent-guards-durable-links'
import type { AgentGuardRun } from './agent-guards-types'

export type RunIndex = Map<string, AgentGuardRun & { title: string }>

function pricer() {
  return usagePricer(cleanUsagePrices(forkUsageLedgerSettings()?.forkUsagePrices))
}

/** BAD-766: how a terminal agent's pane key and its orchestration handle map to each other. */
export type AgentGuardTerminalLinks = {
  handleOf: (paneKey: string) => string | undefined
  paneOf: (handle: string) => string | undefined
}

let terminalLinks: AgentGuardTerminalLinks = {
  handleOf: () => undefined,
  paneOf: () => undefined
}

export function setAgentGuardTerminalLinks(next: AgentGuardTerminalLinks): void {
  terminalLinks = next
}

let durableLinks: (id: string) => DurableRunParent | undefined = () => undefined

/** The orchestration database's record of who started an agent; it survives a restart. */
export function setAgentGuardDurableLinks(
  read: (id: string) => DurableRunParent | undefined
): void {
  durableLinks = read
}

/** A creator's pane key as the ledger knows that pane, when the two spell it differently. */
function knownPane(data: UsageLedgerData | null, pane: string): string {
  return Object.keys(data?.chats ?? {}).find((key) => isEquivalentPaneKey(key, pane)) ?? pane
}

/**
 * Who started this agent, as the id of another agent in the ledger's terms: a chat session id or a
 * terminal pane key; `handle:<h>` names a coordinating terminal whose own pane is not known.
 * BAD-766: terminal workers, and chat workers started from a terminal, are linked too.
 */
function runParentOf(data: UsageLedgerData | null, id: string): string | undefined {
  const own = data?.chats[id]?.parentSessionId
  if (own) {
    return own
  }
  const handle = terminalLinks.handleOf(id)
  const ref = handle
    ? forkAgentQueueRunParent({ terminalHandle: handle })
    : forkAgentQueueRunParent({ sessionId: id })
  if (ref) {
    return 'chat' in ref ? ref.chat : (terminalLinks.paneOf(ref.handle) ?? `handle:${ref.handle}`)
  }
  // Not in memory (an app restart forgets it): the orchestration database remembers.
  const durable = durableLinks(id)
  if (!durable) {
    return undefined
  }
  if ('chat' in durable) {
    return durable.chat
  }
  return 'pane' in durable
    ? knownPane(data, durable.pane)
    : (terminalLinks.paneOf(durable.handle) ?? `handle:${durable.handle}`)
}

/** BAD-2321: the agent a worker start's `from` names, by the id a worker it starts is linked to. */
export function agentRunStarterOf(from: string | undefined): string | undefined {
  const ref = forkAgentQueueRunParentOfFrom(from)
  if (!ref) {
    return undefined
  }
  return 'chat' in ref ? ref.chat : (terminalLinks.paneOf(ref.handle) ?? `handle:${ref.handle}`)
}

/** BAD-1097: who started this agent now, for agent events to follow a run's workers and sub-chats. */
export function agentRunParentOf(id: string): string | undefined {
  return runParentOf(forkUsageLedgerData(), id)
}

/**
 * The coordinator at the top of each agent's dispatch chain, and the agents under each. An agent
 * with no usage record (OpenCode, ACP, Pi, a terminal on an SSH host), or one of its suggestions
 * only (BAD-2109), is a member too but what it spends itself counts $0: `uncounted` says how many, so the cap's view is honest about what it cannot see.
 */
export function buildRunIndex(
  data: UsageLedgerData,
  live: ReadonlySet<string>,
  parentOf: (id: string) => string | undefined = (id) => runParentOf(data, id)
): RunIndex {
  const price = pricer()
  const rootOf = (id: string): string => {
    let root = id
    const seen = new Set([id])
    for (let parent = parentOf(root); parent && !seen.has(parent); parent = parentOf(root)) {
      seen.add(parent)
      root = parent
    }
    return root
  }
  const groups = new Map<
    string,
    { total: number; members: Set<string>; uncounted: number; partial: boolean }
  >()
  const groupOf = (root: string) => {
    const group = groups.get(root) ?? {
      total: 0,
      members: new Set<string>(),
      uncounted: 0,
      partial: false
    }
    groups.set(root, group)
    return group
  }
  for (const chat of Object.values(data.chats)) {
    const group = groupOf(rootOf(chat.sessionId))
    const spend = chatSpend(chat, price)
    group.total += spend.costUsd ?? 0
    group.members.add(chat.sessionId)
    const uncounted = chatSpendUncounted(chat, spend)
    group.partial ||= uncounted || chatSpendPartial(chat, spend)
    if (uncounted && live.has(chat.sessionId)) {
      group.uncounted += 1
    }
  }
  for (const id of live) {
    const root = rootOf(id)
    if (!data.chats[id] && root !== id) {
      const group = groupOf(root)
      group.members.add(id)
      group.uncounted += 1
      group.partial = true
    }
  }
  const index: RunIndex = new Map()
  for (const [rootId, group] of groups) {
    if (group.members.size < 2) {
      continue
    }
    const run = {
      rootId,
      // Only agents still running can be paused; finished ones count toward the total only.
      memberIds: [...group.members].filter((id) => live.has(id)),
      totalUsd: group.total,
      uncounted: group.uncounted,
      ...(group.partial ? { partial: true } : {}),
      title:
        data.chats[rootId]?.title ||
        (rootId.startsWith('handle:') ? 'Terminal coordinator' : `Chat ${rootId.slice(0, 8)}`)
    }
    for (const id of group.members) {
      index.set(id, run)
    }
  }
  return index
}
