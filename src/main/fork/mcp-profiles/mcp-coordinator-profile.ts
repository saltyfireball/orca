// FORK.md "MCP profiles" (BAD-1228): a worker or chat worker started by a coordinator chat that has
// an MCP profile of its own (named at its start, taken from its own coordinator, or picked on the
// chat) runs with the same one, unless the start names a profile (`--mcp-profile`, a `--profile`'s
// or the Task's). A profile the coordinator only took from a default is not carried: the worker's
// own default applies. Checked like a named one: where it cannot apply the start is refused.
import { forkMcpProfileExists } from '../../../shared/fork/mcp-profiles'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import {
  assertForkMcpProfileApplies,
  currentForkMcpLaunchScope,
  runInForkMcpLaunchScope
} from './mcp-launch-scope'
import { forkMcpConfig, forkMcpLoadedState } from './mcp-profiles-service'

/** The coordinator chat's own MCP profile, if it has one that still exists. */
export async function forkCoordinatorMcpProfile(
  caller: OrchestrationEntryCaller | undefined
): Promise<string | undefined> {
  const session = sessionCallerOf(caller)
  const state = session ? await forkMcpLoadedState() : null
  const chosen = session ? state?.store.get(session.sessionId)?.chosen : undefined
  return chosen && forkMcpProfileExists(forkMcpConfig().profiles, chosen) ? chosen : undefined
}

export async function forkWithCoordinatorMcpProfile<T>(
  caller: OrchestrationEntryCaller | undefined,
  params: { agent?: string; terminal?: string },
  run: () => Promise<T>
): Promise<T> {
  // A start that reuses a running terminal launches nothing, so it takes no profile.
  if (currentForkMcpLaunchScope()?.profile || params.terminal) {
    return run()
  }
  const profile = await forkCoordinatorMcpProfile(caller)
  if (!profile) {
    return run()
  }
  assertForkMcpProfileApplies(
    profile,
    { agent: params.agent },
    `This worker takes its coordinator's MCP profile "${profile}" unless the start names another. `
  )
  return runInForkMcpLaunchScope({ kind: 'worker', profile }, run)
}
