// Fork hooks for runtime-automation-service.ts. That upstream file sits at max-lines, so each
// launcher takes the fork's wrapping in one call (v1.4.309 merge), in the order it ran there.
import type { Automation } from '#shared/automations/automation-definition'
import { forkAsAutomationRun } from '../codex-tier/background-codex-tier'
import { forkMcpLaunched } from '../mcp-profiles/mcp-automation-profiles'
import { forkAutomationSetupOfPerson } from '../repo-programs-off/automation-setup-hash'
import {
  withForkAutomationLaunchDefault,
  type ForkLaunchSettingsHost
} from './launch-defaults-apply'

export { bindForkAutomationLimitHold } from '../automation-limit-hold/automation-limit-hold-host'
export { forkAutomationSetupOfPerson }

/** A launcher with the automation's MCP profile (BAD-800) and its launch default (FORK.md "Launch
 *  defaults") applied to the automation it starts, whose saved setup hash counts only when a person
 *  made it (BAD-2047), run as background work (BAD-2193). */
export function forkLaunched<
  R extends ForkLaunchSettingsHost,
  Q extends { automation: Automation },
  T
>(launcher: (runtime: R, request: Q) => Promise<T>): (runtime: R, request: Q) => Promise<T> {
  const launched = forkMcpLaunched(launcher)
  return (runtime, request) =>
    forkAsAutomationRun(() =>
      launched(runtime, {
        ...request,
        automation: withForkAutomationLaunchDefault(
          runtime,
          forkAutomationSetupOfPerson(request.automation)
        )
      })
    )
}
