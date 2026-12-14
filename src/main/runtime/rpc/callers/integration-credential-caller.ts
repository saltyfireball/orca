import { InvalidArgumentError, type RpcContext } from '../core'
import { isAgentRpcCaller } from './rpc-caller-identity'

/** An integration's credentials change for the desktop app, the CLI on this host's own socket
 *  (recovery where no app is paired), or a paired client that is not an agent. A CLI that says it
 *  is one, or an agent session's forwarded call, is refused over a pairing. Fork (BAD-1781): a
 *  paired client that declares nothing is an agent too (`resolveRpcCallerIdentity`). */
export function assertIntegrationCredentialCaller(
  context: Pick<RpcContext, 'caller' | 'orchestrationCaller'>,
  refusal: string
): void {
  const { caller } = context
  const pairedAgent =
    caller?.kind === 'paired-device' &&
    (isAgentRpcCaller(caller) || context.orchestrationCaller !== undefined)
  if (!caller || pairedAgent) {
    throw new InvalidArgumentError(refusal)
  }
}
