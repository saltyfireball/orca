// BAD-996: a worker the quit cut gets one continuation message at the next start, also when its
// first start is refused by a surviving provider that is still stopping. Real recovery capsule,
// real restart-resume host, real launch continuation, real chat-survive claim; only the provider
// start is a stand-in that refuses while the claim stops, as the spawn hook does.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AgentSessionRecoveryCapsule } from '../../runtime/agent-session/records/recovery/agent-session-recovery-capsule'
import { continueStructuredAgentSessionsAtLaunch } from '../../runtime/agent-session/lifecycle/structured-agent-session-launch-continuation'
import { createStructuredAgentSessionRestartResume } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-restart-resume-host'
import { recordingStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import {
  marker,
  NOW,
  record
} from '../../native-chat/agent-session-wire/recovery/testing/structured-agent-session-restart-resume.test-fixture'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { chatSurviveClaimStopping, stopChatSurviveClaim } from '../chat-survive/chat-survive-claims'
import type { ChatSurviveClaim } from '../chat-survive/chat-survive-claims'

const BUSY = 'worker-busy'
const IDLE = 'worker-idle'
let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-bad-996-'))
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

/** A surviving provider the next start refused: it ends a moment after `stop`. */
function stoppingClaim(sessionId: string, endsAfterMs: number): ChatSurviveClaim {
  let end!: (value: 'closed') => void
  const ended = new Promise<'closed'>((resolve) => (end = resolve))
  const connection = {
    ended,
    exited: ended,
    stop: () => void setTimeout(() => end('closed'), endsAfterMs),
    release: () => {}
  }
  return {
    connection,
    record: { sessionId, recordPath: '' },
    recordPath: join(directory, 'no-such-record.json'),
    mark: {},
    fence: 1
  } as unknown as ChatSurviveClaim
}

async function startOf(options: { refuseFirstStart: boolean }) {
  const capsule = new AgentSessionRecoveryCapsule(directory)
  // The quit cut the busy worker's turn and recorded its offer; the idle worker was at rest.
  await capsule.record([marker({ sessionId: BUSY, trigger: 'quit' })], NOW)
  const chat = (sessionId: string): AgentSessionRecord =>
    ({ ...record(), sessionId, lease: { ...record().lease, sessionId } }) as AgentSessionRecord
  const sent: string[] = []
  let refusals = 0
  const surfaces = {
    now: () => NOW,
    revealSession: async () => ({ readable: true }),
    readChildWork: () => undefined,
    childWorkOpen: () => false,
    send: async ({ envelope }: { envelope: { sessionId: string } }) => {
      const sessionId = envelope.sessionId
      sent.push(sessionId)
      if (options.refuseFirstStart && refusals === 0) {
        refusals++
        stopChatSurviveClaim(stoppingClaim(sessionId, 50))
      }
      return { ok: true as const, value: { submission: { dispatchState: 'pending' } } }
    },
    awaitSendSettlement: async (sessionId: string) => answer(sessionId),
    awaitSendHandedOver: async (sessionId: string) => answer(sessionId),
    awaitSendDispatched: async (sessionId: string) => answer(sessionId)
  }
  function answer(sessionId: string) {
    // The provider's start fails while the refused provider is still stopping.
    const refused = chatSurviveClaimStopping(sessionId)
    return {
      value: {
        submission: refused
          ? { dispatchState: 'rejected', reason: 'start failed while the old provider stops' }
          : { dispatchState: 'accepted' }
      }
    }
  }
  const handle = definitionOf(chat(BUSY))
  const resume = createStructuredAgentSessionRestartResume(
    {
      store: { getRecord: chat, getConversation: chat, isSessionExplicitlyClosed: () => false },
      adapter: {},
      agents: { definition: () => handle },
      recoveryCapsule: capsule,
      logger: recordingStructuredAgentSessionLogger().logger,
      journalDatabase: { readOnly: false }
    } as never,
    new Map(),
    surfaces as never
  )
  const launch = () =>
    continueStructuredAgentSessionsAtLaunch({
      restartResume: resume,
      store: {
        listHeldSessionIds: () => [BUSY],
        replacedRuntime: () => ({ runtime: 'last-run', fence: 1, runtimeEnd: 'quit' })
      } as never,
      startedAt: NOW + 10,
      previousRunStartedAt: async () => NOW - 10,
      resumeWorkOnRestart: () => true,
      chatsToContinue: async () => [BUSY]
    })
  return { launch, sent }
}

function definitionOf(chat: AgentSessionRecord) {
  const head = chat.providerHandleChain[0].handle
  return { agent: head.agent, handleTransport: head.transport, accountHomeVariable: 'CODEX_HOME' }
}

describe('a worker the quit cut', () => {
  it('is told to continue once when its first start is refused while the old provider stops', async () => {
    const { launch, sent } = await startOf({ refuseFirstStart: true })
    const settled = await launch()
    expect(sent).toEqual([BUSY, BUSY])
    expect([...settled.continued]).toEqual([BUSY])
    expect([...settled.cutByLastRun]).toEqual([])
    // The next start finds nothing left to continue.
    await launch()
    expect(sent).toEqual([BUSY, BUSY])
  })

  it('is told once when its start is not refused, and an idle worker never is', async () => {
    const { launch, sent } = await startOf({ refuseFirstStart: false })
    const settled = await launch()
    expect(sent).toEqual([BUSY])
    expect([...settled.continued]).toEqual([BUSY])
    expect(sent).not.toContain(IDLE)
  })
})
