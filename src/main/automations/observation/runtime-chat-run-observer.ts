import {
  automationRunResultNotRecorded,
  resolveChatAutomationRun,
  withProviderDetail
} from './automation-chat-run-observation'

import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { automationRunFailure } from '#shared/automations/history/automation-run-failure-copy'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredSendEvidenceChanged } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-send-observation'
import type { AutomationRunCompletionObservation } from './run-completion-watcher'
import { tuiAgentDisplayName } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { forkRunLimitFollower } from '../../fork/automation-limit-hold/automation-limit-follow'
import { createAutomationChatRunNoticeWatcher } from './automation-chat-run-notice-watcher'
import { ownerNoticeDatabaseLoading, runtimeNoticeDeps } from './automation-run-owner-notice'
// Fork (v1.4.312 merge): moved out unchanged so this file stays within max-lines with the fork's limit follow.
import { resolveAutomationChatRunMessageId } from './automation-chat-run-message-id'
export { resolveAutomationChatRunMessageId }

export type ObserveAutomationChatRunOptions = {
  automation?: Automation
  quietMs?: number
}

/** `sentByRun`: the run sent its prompt into an existing or new chat itself, under its run-derived
 *  message id, rather than through a launch that leaves a receipt. */
export async function observeAutomationChatRun(
  runtime: OrcaRuntimeService,
  run: AutomationRun,
  signal: AbortSignal,
  sentByRun = false,
  options?: ObserveAutomationChatRunOptions
): Promise<AutomationRunCompletionObservation> {
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  if (!host || !run.chatSessionId) {
    throw new Error('Chat session unavailable')
  }
  const store = await runtime.parts.host.openAgentSessionRecordStore()
  const agent =
    tuiAgentDisplayName(store.getConversation(run.chatSessionId)?.provider ?? 'Agent') ?? 'Agent'
  const messageId = resolveAutomationChatRunMessageId(store, run, sentByRun)
  if (!messageId) {
    return {
      status: 'dispatch_failed',
      ...automationRunFailure('agentCouldNotConfirmPromptOpenChat', { agent })
    }
  }
  const sessionId = run.chatSessionId
  const automation =
    options?.automation ??
    runtime.parts.host
      .requireStore()
      .listAutomations()
      .find((entry) => entry.id === run.automationId)
  await ownerNoticeDatabaseLoading(run, automation, runtime.parts.bots.records.list())
  return new Promise((resolve, reject) => {
    let release: (() => void) | undefined
    let stopTurnEnds: (() => void) | undefined
    let settled = false
    let reading = false
    let dirty = false
    let epoch = ''
    let submissionId = messageId
    let turnItemId: string | null = null
    // Fork (BAD-1332): a run whose turn ended at a usage limit follows the chat's limit resume.
    const limitFollow = forkRunLimitFollower(host, run, sessionId, agent)
    const noticeWatcher = createAutomationChatRunNoticeWatcher({
      run,
      sessionId,
      automation,
      bots: runtime.parts.bots.records.list(),
      host,
      deps: runtimeNoticeDeps(runtime),
      getTurnItemId: () => turnItemId,
      quietMs: options?.quietMs
    })
    const finish = (result?: AutomationRunCompletionObservation, error?: unknown): void => {
      if (settled) {
        return
      }
      settled = true
      limitFollow.stop()
      noticeWatcher?.dispose()
      clearTimeout(deadline)
      signal.removeEventListener('abort', abort)
      release?.()
      stopTurnEnds?.()
      if (error) {
        reject(error)
      } else {
        resolve(result!)
      }
    }
    const abort = (): void => finish(undefined, new Error('request_aborted'))
    const deadline = setTimeout(
      () =>
        finish({
          status: 'dispatch_failed',
          ...automationRunFailure('agentNoResultWithin6h', { agent })
        }),
      Math.max(1, (run.dispatchedAt ?? run.createdAt) + 6 * 60 * 60 * 1000 - Date.now())
    )
    const read = async (): Promise<void> => {
      if (settled) {
        return
      }
      if (reading) {
        return
      }
      reading = true
      try {
        do {
          dirty = false
          const current = () => !settled && !dirty
          const snapshot = await host.reads.automationRun(sessionId, messageId, [submissionId])
          if (!current()) {
            continue
          }
          const queued = await host.reads.queuedSendAnswer(sessionId, messageId)
          if (!current()) {
            continue
          }
          const { submission, turnItem, observation } = resolveChatAutomationRun(
            snapshot,
            messageId,
            agent,
            queued
          )
          // The snapshot was read without this handed-over message's id, so it may lack its turn.
          if (submission && submission.clientMessageId !== submissionId) {
            submissionId = submission.clientMessageId
            dirty = true
            continue
          }
          // A dispatched run's prompt was already taken, so a chat without it holds a run sent before
          // prompts had derived ids. Decide only once the chat is idle, so a running turn can finish.
          if (sentByRun && !submission && !queued) {
            const work = await host.currentWork(sessionId)
            if (!current()) {
              continue
            }
            if (!work || (!work.working() && !work.hasActionablePrompt())) {
              finish({ status: 'dispatch_failed', ...automationRunResultNotRecorded(agent) })
              return
            }
            continue
          }
          if (submission) {
            const prevTurnItemId = turnItemId
            turnItemId = turnItem?.itemId ?? null
            if (!observation && turnItemId && turnItemId !== prevTurnItemId) {
              noticeWatcher?.onTurnChanged()
            }
          }
          if (observation) {
            // Fork (BAD-1332): limit-stopped, not failed; the chat's limit resume completes the run.
            if (
              limitFollow.follows(snapshot, turnItem?.itemId ?? null, observation, finish, deadline)
            ) {
              return
            }
            finish(await withProviderDetail(observation, turnItem, host, sessionId))
            return
          }
        } while (dirty && !settled)
      } catch (error) {
        if (!dirty) {
          finish(undefined, error)
        }
      } finally {
        reading = false
        if (dirty && !settled) {
          queueMicrotask(() => void read())
        }
      }
    }
    const reread = (): void => {
      dirty = true
      queueMicrotask(() => void read())
    }
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) {
      abort()
      return
    }
    // A chat's turn end is when an unmatched run's chat goes idle.
    stopTurnEnds = sentByRun
      ? host.subscribeTurnCompletions({
          id: `automation-run:${run.id}`,
          emit: (event) => {
            if (event.type === 'completion' && event.completion.sessionId === sessionId) {
              reread()
            }
          }
        })
      : undefined
    release = host.observeConversationPublications(sessionId, {
      next: (hint) => {
        if (settled) {
          return
        }
        if (hint.kind === 'end') {
          finish(undefined, new Error('Chat session host stopped'))
          return
        }
        // Decided as each change arrives, so one that lands during a read always leads to another.
        const changed = structuredSendEvidenceChanged(hint, epoch)
        epoch = hint.cursor?.epoch ?? ''
        if (changed) {
          reread()
        }
        noticeWatcher?.onPublication(hint.kind, hint.commit?.publication)
      },
      error: (error) => finish(undefined, error)
    })
    if (settled) {
      release()
    }
  })
}
