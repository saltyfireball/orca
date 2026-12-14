// BAD-1788 (FORK.md "Owner-only actions"): upstream lets a remote agentCliUpdate.autoRun install past
// this host's own agentCliUpdateMode off ("host-admin may bypass a personal preference"). In the fork
// that setting needs a person (settings-access.ts), so a run another computer asks for honours it
// too: a host set off installs no agent CLI automatically, asked locally or remotely.
import { resolveAgentCliUpdateMode } from '../../../shared/updater/agent-cli-update-mode'

/** Hook in agent-cli-auto-update-admission.ts: true when this host's mode, as admission reads it
 *  (the team policy already folded in), is off. `remote` no longer lets the run past it. */
export function forkAgentCliUpdateOff(
  _remote: boolean | undefined,
  settings: Parameters<typeof resolveAgentCliUpdateMode>[0]
): boolean {
  return resolveAgentCliUpdateMode(settings) === 'off'
}
