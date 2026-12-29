// Fork hooks for send-methods.ts (`orchestration.send`). That upstream file sits at max-lines, so its
// bot route and report mailbox imports come through here with the fork's hooks, one namespace
// import, and each hook is one call in the order it ran there (BAD-1640).
import type { ForkDoneRefusedReceipt } from '#shared/orchestration/mailbox/orchestration-send-result'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { RpcContext } from '../../runtime/rpc/core'
import { routeBotMail as upstreamRouteBotMail } from '../../runtime/rpc/methods/orchestration/messaging/bot-chat-address'
import {
  NO_SENDER_ADDRESS,
  serviceSenderLabel,
  serviceSenderSnapshot
} from '../../runtime/rpc/methods/orchestration/messaging/service-sender-snapshot'
import { forkGateWorkerDone } from '../completion-contract/completion-gate-live'
import { serviceReplyToOfSend } from './service-reply-route'
import { forkRecordServiceMailRoute } from './service-worker-mail'

export {
  dispatchReportMailbox,
  isDispatchReportType
} from '../../runtime/orchestration/workers/reports/dispatch-report-mailbox'
// Upstream's local dispatch target reads, passed on so send-methods.ts stays within max-lines.
export {
  resolveDeliverableLocalDispatch,
  resolveLocalDispatchSendTarget
} from '../../runtime/rpc/methods/orchestration/messaging/send-dispatch-target'
import { forkWorkerDoneMcpDown } from '../mcp-down/mcp-down-hooks'
import { sessionCallerOf } from '../../runtime/orchestration/addressing/orchestration-caller-identity'

type SendContext = Pick<RpcContext, 'runtime' | 'orchestrationCaller' | 'pairedDeviceId'>
type ReplyParams = Parameters<typeof serviceReplyToOfSend>[1]

/** A send with no terminal or chat behind it: the service it is saved as, and where its answer goes. */
export type ForkServiceSend = {
  snapshot: string | undefined
  replyTo: Awaited<ReturnType<typeof serviceReplyToOfSend>>
  label: () => string
}

/** BAD-1075: a sender with no terminal or chat is saved under the name its card shows. BAD-1093:
 *  where a service's answer goes, refused before anything is stored. */
export async function forkServiceSend(
  context: SendContext,
  params: ReplyParams & { serviceName?: string },
  from: string
): Promise<ForkServiceSend> {
  const { runtime } = context
  const asService = from === NO_SENDER_ADDRESS && !context.orchestrationCaller
  const sources = {
    bots: () => runtime.parts.bots.records.list(),
    machineName: () => runtime.parts.host.readMachineName(),
    pairedDeviceName: (id: string) => runtime.parts.host.pairedDeviceName(id)
  }
  const input = { serviceName: params.serviceName, pairedDeviceId: context.pairedDeviceId }
  const snapshot = asService ? serviceSenderSnapshot(sources, input) : undefined
  const replyTo = await serviceReplyToOfSend(runtime, params, Boolean(snapshot))
  return { snapshot, replyTo, label: () => serviceSenderLabel(sources, input) }
}

/** Upstream's bot route; a service's send carries its snapshot, and (BAD-1265) the receiving bot
 *  reads the service's name, not "your owner's agent". */
export function botMail(
  service: ForkServiceSend,
  context: Parameters<typeof upstreamRouteBotMail>[0],
  input: Parameters<typeof upstreamRouteBotMail>[1]
): ReturnType<typeof upstreamRouteBotMail> {
  return upstreamRouteBotMail(context, {
    ...input,
    ...(service.snapshot
      ? {
          senderSnapshot: service.snapshot,
          fromService: {
            sender: service.label(),
            ...(service.replyTo ? { replyTo: service.replyTo } : {})
          }
        }
      : {})
  })
}

/** BAD-676: a Task with done checks runs them before its worker's done settles it; an answer is
 *  the send's receipt, recorded as the mutation's. */
export async function forkDoneGate<P extends Parameters<typeof forkGateWorkerDone>[2]>(
  context: Pick<
    RpcContext,
    'runtime' | 'markWorkerDoneMutationEffectFree' | 'recordMutationReceipt' | 'orchestrationCaller'
  >,
  db: OrchestrationDb,
  params: P,
  dispatchId: string | undefined
): Promise<{ receipt: ForkDoneRefusedReceipt } | { params: P }> {
  const gate = await forkGateWorkerDone(context.runtime, db, params, dispatchId)
  if (gate.kind === 'answer') {
    context.markWorkerDoneMutationEffectFree?.()
    context.recordMutationReceipt?.(gate.receipt)
    return { receipt: gate.receipt }
  }
  // BAD-1877: the report names the MCP servers the worker's chat ran without.
  const session = sessionCallerOf(context.orchestrationCaller)?.sessionId
  return { params: forkWorkerDoneMcpDown(gate.params, session) }
}

/** BAD-1222: a service's mail to a worker keeps where its answer goes. */
export async function forkRecordServiceMail(
  receipt: unknown,
  service: ForkServiceSend
): Promise<void> {
  await forkRecordServiceMailRoute(receipt, service.snapshot ? service.replyTo : undefined)
}
