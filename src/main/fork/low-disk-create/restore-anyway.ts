// BAD-1857 (FORK.md "A new workspace on a nearly full disk"): Restore anyway is a person's answer,
// as Create anyway is. A caller the host reads as an agent (the same reading as an agent's create,
// forkAgentCreateProgramsOff) gets no override: its flag is ignored.
import type { GateContext } from '../pairing-person/pairing-person-gate'
import { forkAgentCreateProgramsOff } from '../repo-programs-off/agent-create-caller'

export async function forkPersonRestoreAnyway(
  ctx: GateContext,
  params: { forkRestoreAnyway?: true; callerAgentMarker?: string }
): Promise<boolean> {
  if (params.forkRestoreAnyway !== true) {
    return false
  }
  const agent = await forkAgentCreateProgramsOff(ctx, params)
  return agent.forkRepoProgramsOff !== true
}
