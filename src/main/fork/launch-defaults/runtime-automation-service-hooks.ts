// Fork hooks for runtime-automation-service.ts. That upstream file sits at max-lines, so each
// launcher takes the fork's wrapping in one call (v1.4.309 merge), in the order it ran there.
import type { Automation } from '../../../shared/automations/automation-definition'
import { forkMcpLaunched } from '../mcp-profiles/mcp-automation-profiles'
import {
  withForkAutomationLaunchDefault,
  type ForkLaunchSettingsHost
} from './launch-defaults-apply'

export { bindForkAutomationLimitHold } from '../automation-limit-hold/automation-limit-hold-host'

/** A launcher with the automation's MCP profile (BAD-800) and its launch default (FORK.md "Launch
 *  defaults") applied to the automation it starts. */
export function forkLaunched<
  R extends ForkLaunchSettingsHost,
  Q extends { automation: Automation },
  T
>(launcher: (runtime: R, request: Q) => Promise<T>): (runtime: R, request: Q) => Promise<T> {
  const launched = forkMcpLaunched(launcher)
  return (runtime, request) =>
    launched(runtime, {
      ...request,
      automation: withForkAutomationLaunchDefault(runtime, request.automation)
    })
}
