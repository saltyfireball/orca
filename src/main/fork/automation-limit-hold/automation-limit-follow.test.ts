// Automation limit hold (BAD-1332) through the real chat run observer: a run whose turn a usage
// limit ended is recorded limit-stopped and stays open, the chat's limit resume (its next turn
// ending well) completes it, and a prompt its signed-out account refused is skipped, not failed.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { AgentJournalSnapshot } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionTurnCompletionEvent } from '../../../shared/agent-session/view/agent-session-turn-completion-wire'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AUTOMATION_LIMIT_STOPPED_CODE,
  AUTOMATION_SIGNED_OUT_CODE
} from '../../../shared/fork/automation-limit-hold'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { automationRunOperationId } from '../../automations/launch/automation-run-operation'
import { observeAutomationChatRun } from '../../automations/observation/runtime-chat-run-observer'
import { withFlatParts } from '../flat-runtime.test-fixture'
import {
  automationLimitStoppedResult,
  setForkAutomationLimitStopNote
} from './automation-limit-stop-note'

const NOW = Date.parse('2026-11-25T02:00:00Z')
const RESET = NOW + 3 * 60 * 60_000

const run: AutomationRun = {
  id: 'run-9',
  automationId: 'auto-1',
  title: 'Nightly tidy',
  scheduledFor: NOW,
  status: 'dispatched',
  trigger: 'scheduled',
  workspaceId: 'ws-1',
  sessionKind: 'chat',
  chatSessionId: 'chat-1',
  terminalSessionId: null,
  terminalPaneKey: null,
  terminalPtyId: null,
  outputSnapshot: null,
  precheckResult: null,
  usage: null,
  error: null,
  startedAt: NOW,
  dispatchedAt: NOW,
  createdAt: NOW
}
const messageId = automationRunOperationId(run, 'run-message')

function limitStoppedChat(): AgentJournalSnapshot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the run read uses
  return {
    sessionId: 'chat-1',
    cursor: { epoch: 'e', sequence: 1 },
    submissions: [{ clientMessageId: messageId, dispatchState: 'accepted', providerItemId: null }],
    items: [
      {
        itemId: 'turn-1',
        body: {
          kind: 'turn',
          turnId: 'turn-1',
          state: 'completed',
          outcome: 'failure',
          userItemId: agentJournalSubmissionKey(messageId)
        }
      },
      {
        itemId: 'reply-1',
        turnScope: { kind: 'turn', turnItemId: 'turn-1' },
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Half done.' }] }
      },
      {
        itemId: 'limit-1',
        turnScope: { kind: 'turn', turnItemId: 'turn-1' },
        body: {
          kind: 'status',
          failure: { kind: 'usageLimitReached', usageLimit: { resetsAt: RESET } }
        }
      }
    ]
  } as unknown as AgentJournalSnapshot
}

function signedOutChat(): AgentJournalSnapshot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the run read uses
  return {
    sessionId: 'chat-1',
    cursor: { epoch: 'e', sequence: 1 },
    submissions: [
      {
        clientMessageId: messageId,
        dispatchState: 'rejected',
        providerItemId: null,
        rejection: { kind: 'notSignedIn' }
      }
    ],
    items: []
  } as unknown as AgentJournalSnapshot
}

function observe(snapshot: AgentJournalSnapshot) {
  const listeners: ((event: AgentSessionTurnCompletionEvent) => void)[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the host reads the observer calls
  setStructuredAgentSessionHost({
    reads: {
      automationRun: async () => snapshot,
      queuedSendAnswer: async () => null,
      currentWork: async () => ({ working: () => false, hasActionablePrompt: () => false })
    },
    journalReads: async () => ({ turnContinuation: async () => null }),
    usageLimitContinue: {
      onDispositionChange: () => () => {},
      awaitLimitSwitch: async () => null,
      disposition: () => null
    },
    subscribeTurnCompletions: (listener: {
      emit: (event: AgentSessionTurnCompletionEvent) => void
    }) => {
      listeners.push(listener.emit)
      return () => listeners.splice(listeners.indexOf(listener.emit), 1)
    },
    observeConversationPublications: (
      _sessionId: string,
      observer: { next: (hint: unknown) => void }
    ) => {
      queueMicrotask(() => observer.next({ kind: 'snapshot', journal: null, source: 'local' }))
      return () => {}
    }
  } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the runtime calls the observer makes
  const runtime = withFlatParts({
    ensureStructuredAgentSessionHost: async () => {},
    requireStore: () => ({ listAutomations: () => [] }),
    bots: { list: () => [] },
    openAgentSessionRecordStore: async () => ({
      getOperationRow: () => undefined,
      getConversation: () => ({ provider: 'claude', location: { workspaceId: 'ws-1' } })
    })
  }) as unknown as OrcaRuntimeService
  let settled: Awaited<ReturnType<typeof observeAutomationChatRun>> | undefined
  void observeAutomationChatRun(runtime, run, new AbortController().signal, true).then(
    (value) => (settled = value)
  )
  const completion = (
    turnId: string,
    outcome: 'success' | 'failure',
    failure?: Record<string, unknown>
  ) => {
    // A copy: a settled run unsubscribes while this loops.
    for (const emit of listeners.slice()) {
      emit({
        type: 'completion',
        completion: {
          scope: { kind: 'local' } as never,
          sessionId: 'chat-1',
          turnId,
          outcome,
          completedAt: Date.now(),
          ...(failure ? { failure: failure as never } : {})
        }
      })
    }
  }
  return { settled: () => settled, completion }
}

const notes: ReturnType<typeof automationLimitStoppedResult>[] = []

beforeEach(() => {
  vi.useFakeTimers({ now: NOW + 60_000, toFake: ['Date'] })
  notes.length = 0
  setForkAutomationLimitStopNote(async (noted, resetsAt) => {
    notes.push(automationLimitStoppedResult(noted, resetsAt))
  })
})
afterEach(() => {
  vi.useRealTimers()
  setStructuredAgentSessionHost(null)
  setForkAutomationLimitStopNote(null)
})

it('records a limit-stopped run open, follows a second stop, and completes on the resumed turn', async () => {
  const chat = observe(limitStoppedChat())
  await vi.waitFor(() => expect(notes).toHaveLength(1))
  expect(notes[0]).toMatchObject({
    runId: 'run-9',
    status: 'dispatched',
    dispatchedAt: NOW,
    errorCode: AUTOMATION_LIMIT_STOPPED_CODE,
    errorParams: { resetsAt: RESET }
  })
  expect(notes[0]?.error).toMatch(/^Limit-stopped: its turn ended at a usage limit that resets /)
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve()
  }
  expect(chat.settled()).toBeUndefined()

  // The limit resume's continue hits the limit again: still limit-stopped, with the new reset.
  chat.completion('turn-2', 'failure', {
    kind: 'usageLimitReached',
    usageLimit: { resetsAt: RESET + 60 * 60_000 }
  })
  expect(notes).toHaveLength(2)
  expect(notes[1]?.errorParams).toEqual({ resetsAt: RESET + 60 * 60_000 })
  expect(chat.settled()).toBeUndefined()

  chat.completion('turn-3', 'success')
  await vi.waitFor(() => expect(chat.settled()).toBeDefined())
  expect(chat.settled()).toMatchObject({ status: 'completed', error: null })
  expect(chat.settled()?.outputSnapshot?.content.trim()).toBe('Half done.')
})

it('fails a limit-stopped run whose next turn ends another way', async () => {
  const chat = observe(limitStoppedChat())
  await vi.waitFor(() => expect(notes).toHaveLength(1))
  chat.completion('turn-2', 'failure', { kind: 'providerUnavailable' })
  await vi.waitFor(() => expect(chat.settled()).toBeDefined())
  expect(chat.settled()?.status).toBe('dispatch_failed')
  expect(chat.settled()?.error).toMatch(/did not complete this run after its usage limit/)
})

it('skips a run whose prompt its signed-out account refused, with the reason', async () => {
  const chat = observe(signedOutChat())
  await vi.waitFor(() => expect(chat.settled()).toBeDefined())
  expect(chat.settled()).toMatchObject({
    status: 'skipped_unavailable',
    errorCode: AUTOMATION_SIGNED_OUT_CODE
  })
  expect(chat.settled()?.error).toMatch(/^Skipped: Claude's account is signed out\./)
})
