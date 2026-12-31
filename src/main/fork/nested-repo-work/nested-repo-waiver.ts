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

type DiscardRequest = { forkDiscardNestedRepos?: boolean }

/** BAD-2248: the Orca window's own discard, after its second question named the repositories. */
export function forkWithPersonDiscardWaiver<T>(
  request: DiscardRequest,
  run: () => Promise<T>
): Promise<T> {
  return waivers.run({ nested: request.forkDiscardNestedRepos === true, submodules: false }, run)
}

/** A discard over RPC: the waiver counts only for a caller the host does not read as an agent. */
export async function forkWithCallerDiscardWaiver<T>(
  ctx: GateContext,
  request: DiscardRequest,
  run: () => Promise<T>
): Promise<T> {
  const waived =
    request.forkDiscardNestedRepos === true &&
    !('forkRepoProgramsOff' in (await forkAgentCreateProgramsOff(ctx, {})))
  return forkWithPersonDiscardWaiver({ forkDiscardNestedRepos: waived }, run)
}

/** BAD-2307: a folder delete over RPC, after the second question named the repositories in it. */
export function forkWithCallerFileDeleteWaiver<T>(
  ctx: GateContext,
  request: { forkDeleteNestedRepos?: boolean },
  run: () => Promise<T>
): Promise<T> {
  const waived = { forkDiscardNestedRepos: request.forkDeleteNestedRepos }
  return forkWithCallerDiscardWaiver(ctx, waived, run)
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
