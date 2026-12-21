// FORK.md "Workspace creation for an agent runs no repository programs" (BAD-1759): BAD-1720 turned
// the repository's programs off for a worker start and a move's target, which ask for it. An agent
// that runs `orca worktree create` (or `orca agent launch` into a new workspace) itself asks for
// nothing, so its checkout still ran the hook and filters an untrusted repository's config names.
// Here the host decides from the caller, as for pairing (BAD-1374, BAD-1731): an orchestration
// caller, an agent marker in the CLI's environment, a terminal that hosts an agent, or an agent among
// the processes that started the CLI, and since BAD-1824 any paired client that is not a phone or a
// claimed window. The flag only turns programs off, so leaving a field out gains
// a caller nothing; the trust check (Always trust of the project's hooks) stays in
// forkCreateWithRepoProgramsOff.
import { forkPairingAgentCaller, type GateContext } from '../pairing-person/pairing-person-gate'

type CreateCallerReport = { callerAgentMarker?: string; callerTerminalHandle?: string }

type AgentCreate = {
  forkRepoProgramsOff: true
  approvedSetupHash: undefined
  approvedSetupHashes: undefined
}

// BAD-2030: an approval hash is a person's answer, so an agent's own is dropped; the host's
// approvals (forkAgentSetupRequest) decide its setup instead.
const AGENT_CREATE: AgentCreate = {
  forkRepoProgramsOff: true,
  approvedSetupHash: undefined,
  approvedSetupHashes: undefined
}

/** For an agent's create: programs off and no approval hash of its own; `{}` for a person. */
export async function forkAgentCreateProgramsOff(
  ctx: GateContext,
  report: CreateCallerReport
): Promise<AgentCreate | Record<never, never>> {
  if (ctx.orchestrationCaller !== undefined) {
    return AGENT_CREATE
  }
  try {
    const agent = await forkPairingAgentCaller(ctx, {
      agentMarker: report.callerAgentMarker,
      terminalHandle: report.callerTerminalHandle
    })
    return agent ? AGENT_CREATE : {}
  } catch {
    // A caller that cannot be read gets the safe side: no repository program runs.
    return AGENT_CREATE
  }
}
