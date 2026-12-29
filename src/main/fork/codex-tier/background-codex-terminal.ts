// BAD-2193, terminals (FORK.md "Background Codex work runs on the default tier"): the startup plan's
// inputs for a worker's or an automation's Codex terminal name the default tier, unless the launch,
// the owner's Settings or the command itself already names one. Both terminal planners import this
// in place of upstream's `resolveAgentStartupPlanInputs`.
import {
  resolveAgentStartupPlanInputs,
  type AgentStartupPlanInputs
} from '#shared/agent-launch/startup/agent-startup-plan-inputs'
import { forkInBackgroundLaunch } from './background-codex-tier'

const NAMES_TIER = /\bservice_tier\b/

export function forkAgentStartupPlanInputs(
  args: Parameters<typeof resolveAgentStartupPlanInputs>[0]
): AgentStartupPlanInputs {
  const inputs = resolveAgentStartupPlanInputs(args)
  const { serviceTier, fastMode } = inputs.sessionOptions ?? {}
  if (
    inputs.agent !== 'codex' ||
    !forkInBackgroundLaunch() ||
    serviceTier !== undefined ||
    fastMode !== undefined ||
    NAMES_TIER.test(`${inputs.agentArgs ?? ''} ${inputs.cmdOverrides.codex ?? ''}`)
  ) {
    return inputs
  }
  const tier = '-c service_tier=default'
  return { ...inputs, agentArgs: inputs.agentArgs ? `${tier} ${inputs.agentArgs}` : tier }
}
