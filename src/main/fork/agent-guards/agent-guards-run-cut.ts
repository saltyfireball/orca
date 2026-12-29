// BAD-2219 (FORK.md "Spend caps for every agent"): stops an automation's run inside its turn, past a
// spend cap of its automation or the time limit of one run. Only a run nobody attends: the turn the
// run's own prompt started, with no person writing in it. Any other chat is paused between turns.
import type { AgentGuardEnforceHost } from './agent-guards-enforce'
import type { AgentGuardPause } from './agent-guards-state'
import {
  forgetAutomationRunStop,
  noteAutomationRunStop,
  runCapStopText,
  runTimeStopText
} from './automation-run-stops'

export async function cutAutomationRun(
  host: AgentGuardEnforceHost,
  id: string,
  automationId: string,
  time: boolean
): Promise<void> {
  const { ports } = host.deps
  const chat = host.deps.records.get(id)?.kind !== 'terminal'
  if (host.isPaused(id) || (chat && !ports.chatInTurn(id))) {
    return
  }
  // A terminal's spend is checked after each of its tool calls.
  const hit = chat
    ? host.caps
        .of(id)
        .limits.find(
          (limit) => limit.scope.startsWith('automation') && limit.spentUsd >= limit.capUsd
        )
    : undefined
  const minutes = time ? (host.deps.automationRunMinutes?.(automationId) ?? 0) : 0
  const turn = hit || minutes > 0 ? await host.deps.automationTurn?.(id, automationId) : null
  if (!turn || (!hit && host.deps.now() - turn.startedAt < minutes * 60_000)) {
    return
  }
  noteAutomationRunStop(turn.runId, hit ? runCapStopText(hit) : runTimeStopText(minutes))
  const meta = host.metaOf(id)
  const stopped = chat ? await ports.stopChat(id) : await ports.stopTerminal(id, meta.agent)
  if (!stopped && chat) {
    // Refused, or the turn just ended: the next check sees which.
    forgetAutomationRunStop(turn.runId)
    return
  }
  const pause: AgentGuardPause = hit
    ? {
        reason: 'spend',
        at: host.deps.now(),
        capUsd: hit.capUsd,
        spentUsd: hit.spentUsd,
        scope: hit.scope
      }
    : { reason: 'time', at: host.deps.now(), minutes }
  await host.pause(id, meta, stopped ? pause : { ...pause, notInterrupted: true })
}
