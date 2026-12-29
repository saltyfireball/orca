// BAD-1861 (FORK.md "An ordinary chat sets a saved wait"): a chat's wait runs through upstream's
// reused chat launch, into the chat that made it (a /clear's successor included, an idle chat Orca
// closed by itself opened again). When that chat was closed or is gone, the run fails saying so and
// no new chat is started. Any other automation reuses as upstream does.
import type { ForkRuntimeParts } from '../runtime-parts'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { structuredSessionMailReach } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { forkReopenAutoClosedChat } from '../bot-chat-close/bot-chat-reopen'
import { AutomationRunLaunchError } from '../../automations/launch/automation-launch'

type ReuseRequest = {
  automation: Automation
  run: Pick<AutomationRun, 'id'>
  runs: readonly AutomationRun[]
}

/** The chat a chat wait wakes, live now (a /clear's successor included); null when it was closed
 *  or is gone. */
async function liveWakeChat(
  runtime: ForkRuntimeParts<{ chatHost: 'ensureStructuredAgentSessionHost' }>,
  chat: string
): Promise<string | null> {
  // An idle chat Orca closed by itself (BAD-734) opens again for it, as a bot's mail does.
  await forkReopenAutoClosedChat(chat).catch(() => false)
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
  const store = readAgentSessionRecordStore()
  const record = store?.getRecord(chat)
  if (!store || !record) {
    return null
  }
  const reach = structuredSessionMailReach(store, record, null)
  return reach.kind === 'reachable' ? reach.session.sessionId : null
}

/** Launch hook in front of upstream's reused chat. */
export async function forkReuseAutomationChat<R extends ReuseRequest, T>(
  runtime: OrcaRuntimeService,
  request: R,
  reuse: (runtime: OrcaRuntimeService, request: R) => Promise<T | null>
): Promise<T | null> {
  const chat = request.automation.forkWakeChat
  if (!chat) {
    return reuse(runtime, request)
  }
  const live = await liveWakeChat(runtime, chat)
  const reused = live
    ? await reuse(runtime, {
        ...request,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse reads only these fields of a previous run.
        runs: [
          {
            id: `fork-chat-wait:${request.run.id}`,
            automationId: request.automation.id,
            sessionKind: 'chat',
            chatSessionId: live,
            createdAt: 0
          } as unknown as AutomationRun
        ]
      })
    : null
  if (!reused) {
    throw new AutomationRunLaunchError(
      `The chat that made the wait "${request.automation.name.slice(0, 80)}" was closed, so the wait did not wake it, and no new chat was started.`
    )
  }
  return reused
}
