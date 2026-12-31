// BAD-1543 (FORK.md "Pause all", "Spend caps for every agent"): a manual run is exempt from Pause all
// and the automation's spend caps only when a person asked for it: the Orca window, a paired window
// or the owner's phone (`isPersonCaller`), never a teammate's window (BAD-2323).
// `automation.runNow` from an agent's CLI, on this host or over a pairing, or from the owner's deputy (here or relayed) runs under `runAsForkManualRunAsker`,
// and the dispatch refuses it as it refuses a scheduled run, naming who asked.
import { AsyncLocalStorage } from 'node:async_hooks'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { RpcContext } from '../../runtime/rpc/core'
import { isPersonCaller } from '../../runtime/rpc/methods/orchestration/access/worker-approval-access'
import { actingShareScopeOf } from '../../bots/team-share/teammate-view-caller'
import { sessionCallerOf } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import { botOfSession } from '../../bots/chats/bot-session-tabs'
import { forkDeputyMakerInScope, forkDeputyOfSession } from '../deputy/deputy-grant'
import { forkAutomationCapRefusalAny } from '../agent-guards/agent-guards-scopes'
import { forkPauseAllRefusal } from '../pause-all/pause-all-state'

const asker = new AsyncLocalStorage<string>()

type AskerContext = Pick<
  RpcContext,
  'caller' | 'callerScope' | 'orchestrationCaller' | 'clientKind' | 'clientCapabilities' | 'runtime'
>

/** Who asked for this Run now, in words; null for the owner. */
export function forkManualRunAsker(context: AskerContext): string | null {
  const deputy =
    forkDeputyMakerInScope(undefined) ?? (isPersonCaller(context) ? null : deputyHere(context))
  if (deputy && deputy.kind === 'agent') {
    return `the owner's deputy, bot ${deputy.bot ?? 'unnamed'}`
  }
  if (actingShareScopeOf(context.callerScope)) {
    return 'a teammate'
  }
  if (isPersonCaller(context)) {
    return null
  }
  const session = sessionCallerOf(context.orchestrationCaller)?.sessionId
  if (session) {
    const bot = botOfSession(context.runtime.parts.bots.records, session)
    return bot ? `an agent of bot ${bot.name}` : 'an agent'
  }
  if (context.caller?.kind === 'paired-device') {
    return context.caller.agent === true
      ? 'an agent (the orca CLI on a paired computer)'
      : 'a paired computer, not its window'
  }
  return 'an agent (the orca CLI on this host, not the Orca window or a phone)'
}

function deputyHere(context: AskerContext) {
  const actor = forkDeputyOfSession(context)
  return actor ? { kind: 'agent' as const, bot: actor.bot } : null
}

/** Runs `run` (the Run now) as `who`'s; null runs it as the person's. */
export function runAsForkManualRunAsker<T>(who: string | null, run: () => T): T {
  return who === null ? asker.exit(run) : asker.run(who, run)
}

const MAX_ASKED_RUNS = 500
const askedRuns = new Set<string>()

/** Hook of Run now and Rerun (BAD-2298): remembers a run somebody other than the owner asked for. */
export function forkNoteManualRun(who: string | null, started: unknown): void {
  const id: unknown =
    typeof started === 'object' && started !== null ? Reflect.get(started, 'id') : undefined
  if (who === null || typeof id !== 'string') {
    return
  }
  askedRuns.add(id)
  if (askedRuns.size > MAX_ASKED_RUNS) {
    askedRuns.delete([...askedRuns][0]!)
  }
}

/** Whether a manual run is an agent's or a teammate's. After a restart only a chat's is known. */
export function forkAgentAskedForRun(run: Pick<AutomationRun, 'id' | 'startedBy'>): boolean {
  return run.startedBy !== undefined || askedRuns.has(run.id)
}

/** Dispatch hook: why a manual run an agent asked for must not start (its automation's cap, then
 *  Pause all), or null for a person's run. */
export function forkAgentManualRunRefusal(automationId: string): string | null {
  const who = asker.getStore()
  if (!who) {
    return null
  }
  const held = forkAutomationCapRefusalAny(automationId) ?? forkPauseAllRefusal()
  return held ? `${held} ${capitalized(who)} asked for this run with Run now.` : null
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}
