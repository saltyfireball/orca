// Limit carry-on (FORK.md, BAD-1059): the service wired to this process's chat host, Claude account
// service and orchestration mailbox. `startForkLimitCarryOn` is called once the runtime settles, by
// the desktop app and the headless server alike. Keep electron out of this file.
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readLimitSwitchSettings } from '../../../shared/fork/limit-carry-on'
import { readLimitResumeSettings } from '../../../shared/fork/limit-resume'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { chatWorkerDispatches } from '../../runtime/orchestration/workers/turn-stops/chat-worker-error-escalation'
import { claudeAccountMoveService } from '../claude-account-move/claude-account-move-host'
import { idleRecoveryChatPort } from '../idle-recovery/idle-recovery-ports'
import { LimitCarryOn } from './limit-carry-on'
import { limitSwitchCandidates } from './limit-carry-on-accounts'
import { resumeLimitResumeNativeNow, setForkLimitCutObserver } from './limit-resume-native'
import { limitStopNoticePorts } from '../limit-stop/limit-stop-notice-host'
import { LimitStopNotice } from '../limit-stop/limit-stop-notice'

export type LimitCarryOnRuntime = OrcaRuntimeService

let started = false

/** Tells the coordinator of each open Dispatch the chat works, as a Dispatch's own status mail. */
function tellCoordinator(runtime: LimitCarryOnRuntime, sessionId: string, text: string): void {
  let db: ReturnType<LimitCarryOnRuntime['parts']['orchestration']['getOrchestrationDb']>
  try {
    db = runtime.parts.orchestration.getOrchestrationDb()
  } catch {
    // No orchestration store here: no worker has a coordinator to tell.
    return
  }
  for (const { dispatch } of chatWorkerDispatches(sessionId, db)) {
    const message = db.messages.insertMessage({
      from: dispatch.assignee_handle ?? `dispatch:${dispatch.id}`,
      to: `run:${dispatch.run_id}`,
      subject: 'Worker and its usage limit',
      body: text,
      type: 'status',
      runId: dispatch.run_id,
      senderDispatchId: dispatch.id
    })
    try {
      runtime.parts.mail.notifyMessageArrived(message.to_handle, message.type)
    } catch {
      // The mail is stored: the coordinator's next check finds it.
    }
  }
}

export function startForkLimitCarryOn(runtime: LimitCarryOnRuntime): void {
  if (started || process.env.VITEST) {
    return
  }
  started = true
  const labels = new Map<string | null, string>()
  const settings = (): unknown => {
    try {
      return runtime.parts.host.requireStore().getSettings()
    } catch {
      return null
    }
  }
  const candidates = async () => {
    const snapshot = await runtime.parts.host.accounts.getSnapshot()
    const read = limitSwitchCandidates(snapshot, Date.now(), settings() as never)
    read.forEach((candidate) => labels.set(candidate.accountId, candidate.label))
    return read
  }
  const isClaude = (id: string) =>
    getStructuredAgentSessionHost()?.deps.store.getRecord(id)?.provider === 'claude'
  const notice = new LimitStopNotice(limitStopNoticePorts(runtime, { isClaude, candidates }))
  const service = new LimitCarryOn({
    now: Date.now,
    settings: () => readLimitSwitchSettings(settings() as never),
    isClaude,
    hitAccount: (id) => {
      try {
        const found = claudeAccountMoveService().which({ sessionId: id }).sessions[0]
        if (!found) {
          return undefined
        }
        return found.runningAccountId !== undefined
          ? found.runningAccountId
          : found.launch.home === null
            ? undefined
            : found.launch.accountId
      } catch {
        return undefined
      }
    },
    candidates,
    accountLabel: (accountId) => labels.get(accountId) ?? 'its account',
    move: async (id, accountId) => {
      const result = await claudeAccountMoveService().move({ accountId, sessionId: id })
      return result.results[0]?.status === 'moved'
    },
    heldMail: async (id) => {
      const host = getStructuredAgentSessionHost()
      const cards = host ? await (await host.conversation(id)).journal.queuedMessages.list() : []
      return cards.some((card) => card.state === 'waiting')
    },
    stockContinues: async (id, turnItemId) =>
      (await getStructuredAgentSessionHost()?.usageLimitContinue.disposition(id, turnItemId)) ===
      'pending',
    continueNow: async (id) =>
      (await resumeLimitResumeNativeNow(idleRecoveryChatPort(), id)) === 'sent',
    resume: () => readLimitResumeSettings(settings() as never),
    tell: (id, text) => tellCoordinator(runtime, id, text),
    chatName: (id) =>
      getStructuredAgentSessionHost()?.readStatusSummary(id)?.conversationName?.trim() ||
      'A worker',
    stopNotice: (id, cut, hit) => notice.consider(id, cut, hit)
  })
  setForkLimitCutObserver((id, cut) => void service.observe(id, cut))
}
