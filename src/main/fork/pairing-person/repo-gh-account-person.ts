// BAD-2020 (FORK.md "Owner-only actions"): a project's GitHub account binding (repo.ghAccount) picks
// the login whose token Orca's gh calls use and, since BAD-1963, the GH_TOKEN of every terminal and
// chat in that project's workspaces. No orca command sends it (the app's window sets it over IPC, a
// paired window and a phone over their pairing), so the orca CLI's transport sending ghAccount on
// repo.update is an agent speaking the RPC by hand: it waits for a person, and a host with no window
// refuses. The window, a paired window and a phone go at once, as before.
import type { RpcContext } from '../../runtime/rpc/core'
import { normalizeGhAccountBinding } from '../../../shared/github/accounts/account-binding'
import { forkByHandPerson } from './rpc-by-hand-person'

type GateContext = Parameters<typeof forkByHandPerson>[0]
type UpdateParams = { repo: string; updates: Record<string, unknown> }

/** Returns at once unless the call sets or clears ghAccount; then asks a person for an agent. */
export async function forkRepoGhAccountPerson(ctx: GateContext, params: UpdateParams) {
  if (!Object.hasOwn(params.updates, 'ghAccount') || params.updates.ghAccount === undefined) {
    return
  }
  const binding = normalizeGhAccountBinding(params.updates.ghAccount)
  const repo = params.repo.slice(0, 200)
  const detail = binding
    ? `Use GitHub login ${binding.user.slice(0, 100)} on ${binding.host} for project ${repo}.`
    : `Clear project ${repo}'s GitHub login, so it falls back to the default.`
  await forkByHandPerson(ctx, 'repo-gh-account', 'repo', detail)
}

/** Hook in repo.ts: wraps the method list so repo.update asks first when an agent's call carries
 *  ghAccount; every other method is returned as it is. The constraint is plain `object`, as in
 *  forkHoldByHandMethods, so each `defineMethod` name stays a literal for the params parity check. */
export function forkHoldRepoGhAccount<M extends readonly object[]>(methods: M): M[number][] {
  type T = M[number]
  return methods.map((method) => {
    if (!('name' in method) || method.name !== 'repo.update') {
      return method
    }
    type Handler = (params: UpdateParams, ctx: RpcContext) => unknown
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: repo.update is a one-shot handler over RepoUpdate's parsed params.
    const run = (method as unknown as { handler: Handler }).handler
    const handler = async (params: UpdateParams, ctx: RpcContext): Promise<unknown> => {
      await forkRepoGhAccountPerson(ctx, params)
      return run(params, ctx)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: same params and result, awaited after the check.
    return { ...method, handler } as unknown as T
  })
}
