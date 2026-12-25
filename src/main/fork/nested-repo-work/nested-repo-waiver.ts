// BAD-2120: what a person gave up for this delete. It travels with the delete's own async work, so
// no caller between the entry point and the check can lose it, and a delete without it refuses.
import { AsyncLocalStorage } from 'node:async_hooks'
import type { GateContext } from '../pairing-person/pairing-person-gate'
import { forkAgentCreateProgramsOff } from '../repo-programs-off/agent-create-caller'

export type NestedRepoWaiver = {
  /** Force Delete after the refusal named the repositories. */
  nested: boolean
  /** A person's Force Delete, which upstream's own refusal explained for submodules. */
  submodules: boolean
}

type DeleteRequest = {
  force?: boolean
  allowUnverifiedPtyStop?: boolean
  forkDeleteNestedRepos?: boolean
}

const waivers = new AsyncLocalStorage<NestedRepoWaiver>()

export function forkNestedRepoWaiver(): NestedRepoWaiver {
  return waivers.getStore() ?? { nested: false, submodules: false }
}

/** The Orca window's own delete: always a person's. */
export function forkWithPersonNestedRepoWaiver<T>(
  request: DeleteRequest,
  run: () => Promise<T>
): Promise<T> {
  const forced = request.force === true && request.allowUnverifiedPtyStop === true
  return waivers.run(
    { nested: forced && request.forkDeleteNestedRepos === true, submodules: forced },
    run
  )
}

/** A delete over RPC: the waiver counts only for a caller the host does not read as an agent. */
export async function forkWithCallerNestedRepoWaiver<T>(
  ctx: GateContext,
  request: DeleteRequest,
  run: () => Promise<T>
): Promise<T> {
  const asked = request.force === true && request.allowUnverifiedPtyStop === true
  return asked && !('forkRepoProgramsOff' in (await forkAgentCreateProgramsOff(ctx, {})))
    ? forkWithPersonNestedRepoWaiver(request, run)
    : waivers.run({ nested: false, submodules: false }, run)
}
