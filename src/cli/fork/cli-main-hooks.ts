// Fork hooks for cli-main.ts, which sits at its line cap: one namespace import there brings the
// fork's two argv hooks and upstream's local-environment import.
import type { RuntimeClient } from '../runtime/client'
import { forkResolveAutoPlacement } from './auto-placement-resolve'

export {
  isLocalEnvironmentSelector,
  LOCAL_ENVIRONMENT,
  refuseLocalManagementSelector
} from '../hosts/local-environment-selector'
export { forkGateCommandHead } from './gate-specs'

/** SLRM-2266: `--on auto` and `--host auto` name a picked machine, asked on the caller's own Orca. */
export function forkPlaceAutomatically(
  parsed: Parameters<typeof forkResolveAutoPlacement>[0],
  Client: typeof RuntimeClient
): ReturnType<typeof forkResolveAutoPlacement> {
  return forkResolveAutoPlacement(parsed, () => new Client(undefined, undefined, null, null))
}
