// BAD-2217 (FORK.md "Pause all"): an automation run that makes its own workspace asks Pause all and
// the spend cap once more when the workspace exists, just before its agent starts. Held, no agent
// starts, the workspace stays, and the run ends as skipped with the reason.
import { AsyncLocalStorage } from 'node:async_hooks'

export type ForkCreatedWorkspaceHold = { error: string; workspaceId: string }

type Launch = { held: () => string | null; hold?: ForkCreatedWorkspaceHold }

/** The automation launch this call belongs to; every other launch has none and is never held here. */
const launches = new AsyncLocalStorage<Launch>()

function holdsAgent(workspaceId: string): ForkCreatedWorkspaceHold | null {
  const launch = launches.getStore()
  if (!launch) {
    return null
  }
  if (!launch.hold) {
    const reason = launch.held()
    if (reason) {
      launch.hold = {
        workspaceId,
        error: `${reason} This run's workspace was already made and is kept, with no agent in it. The run does not go on by itself: use Run now, or wait for its next run.`
      }
    }
  }
  // Kept once held, so a release in between never starts an agent the run no longer waits for.
  return launch.hold ?? null
}

/** Hook: the agent terminal a new workspace starts with, or none while the run is held. */
export function forkStartupUnlessHeld<T>(workspaceId: string, startup: T): T | undefined {
  return startup !== undefined && holdsAgent(workspaceId) ? undefined : startup
}

/** Hook (agent-launch-executor.ts): throws before a chat or terminal agent opens in a held run's workspace. */
export function forkAssertAgentNotHeld(workspaceId: string): void {
  const hold = holdsAgent(workspaceId)
  if (hold) {
    throw new Error(hold.error)
  }
}

/** Runs an automation's launch; a launch the hold stopped fails with `refused`, whatever its layers threw. */
export async function forkLaunchUnlessHeld<T>(
  held: () => string | null,
  launch: () => Promise<T>,
  refused: (hold: ForkCreatedWorkspaceHold) => Error
): Promise<T> {
  const current: Launch = { held }
  try {
    return await launches.run(current, launch)
  } catch (error) {
    throw current.hold ? refused(current.hold) : error
  }
}
