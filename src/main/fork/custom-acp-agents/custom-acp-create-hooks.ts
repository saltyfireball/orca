// Fork hooks for structured-agent-session-create.ts (FORK.md "Custom ACP agents"). That upstream
// file sits at max-lines, so its pre-commit refusal import comes through here with the fork's, the
// option strip is one line and the pin rides upstream's own resolve call (BAD-1640).
import type { ForkRuntimeParts } from '../runtime-parts'
import { forkCustomAcpCreate } from './custom-acp-create'

export { resolveUncommittedStructuredCreate } from '../../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-precommit-refusal'

type CreateArgs = Parameters<typeof forkCustomAcpCreate>[0]
type Pin = ReturnType<typeof forkCustomAcpCreate>['pin']
type Resolver = ForkRuntimeParts<{ chatHost: 'resolveStructuredAgentSessionCreateIntent' }>
type Resolve = Resolver['parts']['chatHost']['resolveStructuredAgentSessionCreateIntent']

const pins = new WeakMap<object, Pin>()

/** The create's args without the custom agent's name in its options; the pin is kept for them. */
export function forkCustomAcpArgs<A extends CreateArgs>(args: A): A {
  const custom = forkCustomAcpCreate(args)
  const next = { ...args, options: custom.options }
  pins.set(next, custom.pin)
  return next
}

/** Upstream's create-intent resolve, then the custom agent's pin on what it resolved. */
export async function forkResolveCreateIntent(
  args: { runtime: Resolver },
  input: Parameters<Resolve>[0]
): Promise<Awaited<ReturnType<Resolve>>> {
  const resolved =
    await args.runtime.parts.chatHost.resolveStructuredAgentSessionCreateIntent(input)
  const pin = pins.get(args)
  return pin ? pin(resolved) : resolved
}
