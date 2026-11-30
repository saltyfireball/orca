// Fork (BAD-1222): `send --as-service --to dispatch:<id> --reply-to bot:<name>` for a worker a paired
// server runs for this Orca's Run: sent there as `--on` mail to that worker, carried under the bot's chat.
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RpcContext, RpcRequest } from '../../runtime/rpc/core'
import type { RemoteRunLinkRow } from '../../runtime/orchestration/db/remote-owned/remote-run-links'
import { callRemoteOwnedServer } from '../../runtime/orchestration/federation/remote-owned/remote-owned-calls'
import { remoteServerName } from '../../runtime/orchestration/federation/remote-owned/remote-owned-reads'
import { SendParams } from '../../runtime/rpc/methods/orchestration/messaging/send-params'
import { sendPeerMail } from '../../runtime/rpc/methods/orchestration/messaging/peer-mail-send'
import { isServiceMailToRemoteWorker, remoteWorkerAddress } from './service-worker-mail'

const READ_TIMEOUT_MS = 5_000

/** Hook (remote-owned-route.ts): the answer when the call is a service's mail to a worker the
 *  server runs, sent there as `--on` mail; null for every other call, which is forwarded as before. */
export async function forkServiceMailToRemoteWorker(
  runtime: OrcaRuntimeService,
  request: Pick<RpcRequest, 'method'>,
  subject: { link: RemoteRunLinkRow; dispatchId?: string },
  values: Record<string, unknown>,
  ctx: Pick<RpcContext, 'orchestrationCaller' | 'orchestrationMutation' | 'recordMutationReceipt'>
): Promise<{ handled: true; result: unknown } | null> {
  const { link, dispatchId } = subject
  if (!dispatchId || !isServiceMailToRemoteWorker(request.method, values, ctx)) {
    return null
  }
  const server = await remoteServerName(runtime, link.environment_id)
  const shown = await callRemoteOwnedServer(runtime, link, {
    method: 'orchestration.workerShow',
    params: { dispatch: dispatchId },
    timeoutMs: READ_TIMEOUT_MS,
    whileLink: ['open']
  })
  const params = SendParams.parse({
    ...values,
    to: remoteWorkerAddress(shown, dispatchId, server),
    on: link.environment_id,
    run: undefined
  })
  const result = await sendPeerMail({
    params: { ...params, on: link.environment_id },
    runtime,
    orchestrationCaller: undefined,
    attestedCaller: undefined,
    orchestrationMutation: ctx.orchestrationMutation,
    recordMutationReceipt: ctx.recordMutationReceipt
  })
  return { handled: true, result }
}
