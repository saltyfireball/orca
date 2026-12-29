// BAD-2219 (FORK.md "Spend caps for every agent"): why a guard stopped an automation's run inside its
// turn, kept until the run's result is recorded, so run history names the limit instead of saying
// the agent was interrupted.
import type { AgentGuardLimit } from '../../../shared/fork/agent-guards'
import type { AutomationDispatchResult } from '../../../shared/automations/history/automation-run'

const MAX_STOPS = 200
const stops = new Map<string, string>()

export function noteAutomationRunStop(runId: string, text: string): void {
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

/** Hook (`markDispatchResult`): the failed result of a run a guard stopped says which limit did it. */
export function forkGuardStoppedResult(result: AutomationDispatchResult): AutomationDispatchResult {
  const text = stops.get(result.runId)
  if (text === undefined || result.status === 'dispatched' || result.status === 'dispatching') {
    return result
  }
  stops.delete(result.runId)
  return result.status === 'dispatch_failed' && !result.cancel
    ? { ...result, error: text, errorCode: null, errorParams: null, providerDetail: null }
    : result
}
