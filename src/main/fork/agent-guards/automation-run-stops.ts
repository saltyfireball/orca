// BAD-2219 (FORK.md "Spend caps for every agent"): why a guard stopped an automation's run inside its
// turn, kept until the run's result is recorded, so run history names the limit instead of saying
// the agent was interrupted.
import type { AgentGuardLimit } from '../../../shared/fork/agent-guards'
import type { AutomationDispatchResult } from '../../../shared/automations/history/automation-run'

const MAX_STOPS = 200
/** A promise while a terminal run is still being ended (BAD-2247): its result waits for the words. */
const stops = new Map<string, string | Promise<string>>()

export function noteAutomationRunStop(runId: string, text: string | Promise<string>): void {
  stops.set(runId, text)
  for (const oldest of stops.keys()) {
    if (stops.size <= MAX_STOPS) {
      break
    }
    stops.delete(oldest)
  }
}

export function forgetAutomationRunStop(runId: string): void {
  stops.delete(runId)
}

const money = (usd: number): string => `$${usd.toFixed(2)}`

export function runCapStopText({ scope, spentUsd, capUsd }: AgentGuardLimit): string {
  if (scope === 'automation-run') {
    return `Stopped: this run's estimated spend of ${money(spentUsd)} passed its spend cap of ${money(capUsd)} a run.`
  }
  return scope === 'automation-day'
    ? `Stopped: this automation's runs spent ${money(spentUsd)} today, past its daily spend cap of ${money(capUsd)}.`
    : `Stopped: this automation's runs spent ${money(spentUsd)} over the last 7 days, past its weekly spend cap of ${money(capUsd)}.`
}

export const runTimeStopText = (minutes: number): string =>
  `Stopped: this run passed its time limit of ${minutes} minutes.`

/** BAD-2247: what a stopped terminal run says about the commands its agent had started. */
export const runTerminalStopText = (text: string, ended: boolean): string =>
  ended
    ? `${text} Orca ended its terminal too; a command it had detached from that terminal may still be running.`
    : `${text} Commands it started in the background of its terminal may still be running.`

/** Hook (`markDispatchResult`): the failed result of a run a guard stopped says which limit did it. */
export function forkGuardStoppedResult(
  result: AutomationDispatchResult
): AutomationDispatchResult | Promise<AutomationDispatchResult> {
  const text = stops.get(result.runId)
  if (text === undefined || result.status === 'dispatched' || result.status === 'dispatching') {
    return result
  }
  return typeof text === 'string'
    ? stoppedResult(result, text)
    : text.then((words) => stoppedResult(result, words))
}

function stoppedResult(result: AutomationDispatchResult, text: string): AutomationDispatchResult {
  stops.delete(result.runId)
  return result.status === 'dispatch_failed' && !result.cancel
    ? { ...result, error: text, errorCode: null, errorParams: null, providerDetail: null }
    : result
}
