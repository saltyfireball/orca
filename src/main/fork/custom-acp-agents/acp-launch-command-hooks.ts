// FORK.md "Custom ACP agents": hooks for acp-launch-command.ts. That upstream file sits at max-lines,
// so its child-env import comes through this module's one namespace import, and the custom agent's
// account spec rides upstream's host backend lookup in `acpLaunchSpecForAccount` (since v1.4.317).
import type { AcpHostBackend, AcpLaunchSpec } from '../../acp/launch/acp-launch-contract'
import { CUSTOM_ACP_AGENT } from '../../../shared/fork/custom-acp-agents/custom-acp-agent-types'
import { forkCustomAcpLaunchSpec } from './custom-acp-launch-spec'

export { STRUCTURED_CHILD_ENV_TO_DELETE } from '../../runtime/agent-session/environment/structured-session-child-env'

type AccountBackend = Pick<AcpHostBackend, 'spec' | 'pins' | 'specFor'>

/** The spec's host backend, or for the custom agent one whose every home pins the saved program
 *  that home names (`forkCustomAcpLaunchSpec`). */
export function forkAccountBackend(spec: AcpLaunchSpec): AccountBackend | undefined {
  return spec.agent === CUSTOM_ACP_AGENT
    ? { spec, pins: () => true, specFor: (home) => forkCustomAcpLaunchSpec(spec, home) }
    : spec.hostBackend
}
