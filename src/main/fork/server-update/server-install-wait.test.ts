// BAD-1211: an outside install (dotfiles orca-server, run by the dev lane) asks the server before it
// restarts it. The real `orca servers install-wait` loop calls the real fork.serverUpdate.installWait
// handler, which reads a real chat host with a chat mid-turn; only the trace sink, the clock
// between checks and (BAD-1261) chat survive's verdict on the chat's broker are stand-ins.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const trace = vi.hoisted(() => ({ record: vi.fn() }))
const survive = vi.hoisted(() => ({ sessions: new Set<string>() }))
vi.mock('../../crash-reporting/breadcrumbs/durable-crash-breadcrumb', () => ({
  recordDurableCrashBreadcrumb: trace.record
}))
// Whether the chat's provider would carry on under its chat-survive broker through the restart.
vi.mock('../chat-survive/chat-survive-detach', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  chatSurviveWillSurvive: (sessionId: string) => survive.sessions.has(sessionId)
}))

import { waitForServerInstall } from '../../../cli/fork/servers-handlers'
import type { HandlerContext } from '../../../cli/dispatch/dispatch'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { FORK_SERVER_UPDATE_METHODS } from '../../runtime/rpc/methods/fork/fork-server-update'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { HOST_TEST_THREAD as THREAD } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { SERVER_UPDATE_INSTALL_TRACE } from './server-install-wait'
import { forkInstallDeferral, listForkBusyTurns } from './server-update-live'

const CHAT = '5d1e8a36-2c47-4b90-a1f3-6e7c9b0d2a45'

let rig: QueuedMessageTestRig

const TURN: AgentJournalItemIdentity = {
  provider: 'codex',
  threadId: THREAD,
  turnId: 'long-build',
  ordinal: 1
}
const TOOL: AgentJournalItemIdentity = { ...TURN, ordinal: 2 }
const IN_TURN = { kind: 'turn' as const, turnItemId: agentJournalItemKey(TURN) }
const RUNNING_TOOL = {
  kind: 'tool-call' as const,
  name: 'Bash',
  input: { command: 'make fixture-build' },
  callId: 'call-fixture-1',
  state: 'running' as const
}
const MINUTE = 60_000
/** A clock time some minutes after the test's start (a second late: a pass moves the clock a little). */
const minutesIn = (minutes: number) => minutes * MINUTE + 1000

function cliContext(
  flags: Record<string, string>,
  settings: Record<string, unknown> = {}
): HandlerContext {
  const method = FORK_SERVER_UPDATE_METHODS.find(
    (entry) => entry.name === 'fork.serverUpdate.installWait'
  )!
  const runtime = { parts: { host: { requireStore: () => ({ getSettings: () => settings }) } } }
  return {
    flags: new Map(Object.entries(flags)),
    json: true,
    cwd: '/',
    client: {
      call: async (name: string, params: unknown) => {
        expect(name).toBe('fork.serverUpdate.installWait')
        const result = await method.handler(
          method.params.parse(params) as never,
          {
            runtime
          } as never
        )
        return { id: 'rpc-1', ok: true, result, _meta: { runtimeId: 'test' } }
      }
    } as never
  }
}

function installSteps(): Record<string, unknown>[] {
  return trace.record.mock.calls
    .filter(([name]) => name === SERVER_UPDATE_INSTALL_TRACE)
    .map(([, data]) => data as Record<string, unknown>)
}

describe('orca servers install-wait (BAD-1211)', () => {
  beforeEach(async () => {
    trace.record.mockClear()
    survive.sessions.clear()
    forkInstallDeferral.since = null
    forkInstallDeferral.lastAsked = null
    rig = await createQueuedMessageTestRig({ sessionId: CHAT, agent: 'claude' })
    setStructuredAgentSessionHost(rig.host)
  })
  afterEach(async () => {
    vi.useRealTimers()
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  })

  it('holds the install while a chat is mid-turn and gives up at the cap, naming the chat', async () => {
    await rig.workingSend()
    const sleep = vi.fn(async () => undefined)

    const result = await waitForServerInstall(cliContext({ wait: '0', source: 'dev-lane' }), sleep)

    expect(result.outcome).toBe('gave-up')
    expect(result.busy).toBe(1)
    expect(result.chats).toEqual([expect.objectContaining({ sessionId: CHAT, activity: 'turn' })])
    expect(installSteps()).toEqual([
      expect.objectContaining({ step: 'start', source: 'dev-lane', busy: 1, sessions: CHAT }),
      expect.objectContaining({ step: 'gave-up', source: 'dev-lane', busy: 1, sessions: CHAT })
    ])
    expect(installSteps().some((step) => step.step === 'go')).toBe(false)
  })

  it('waits for the turn to end, then records the go-ahead with nothing busy', async () => {
    await rig.workingSend()
    let checks = 0
    const sleep = vi.fn(async () => {
      checks++
      if (checks === 2) {
        await rig.stop()
        await eventually(() => expect(listForkBusyTurns()).toEqual([]))
      }
    })

    const result = await waitForServerInstall(cliContext({ wait: '30' }), sleep)

    expect(result.outcome).toBe('idle')
    expect(checks).toBe(2)
    expect(installSteps()).toEqual([
      expect.objectContaining({ step: 'start', busy: 1, sessions: CHAT }),
      expect.objectContaining({ step: 'go', busy: 0, sessions: '' })
    ])
  })

  it('goes at once with no wait when no chat is working', async () => {
    const sleep = vi.fn(async () => undefined)
    const result = await waitForServerInstall(cliContext({}), sleep)
    expect(result).toMatchObject({ outcome: 'idle', busy: 0, waitMinutes: 30 })
    expect(sleep).not.toHaveBeenCalled()
    expect(installSteps().map((step) => step.step)).toEqual(['start', 'go'])
  })

  it('lets a chat that chat survive carries across the restart through, and says so (BAD-1261)', async () => {
    await rig.workingSend()
    survive.sessions.add(CHAT)
    const sleep = vi.fn(async () => undefined)

    const result = await waitForServerInstall(
      cliContext({ wait: '0', source: 'orca-server' }),
      sleep
    )

    expect(result).toMatchObject({ outcome: 'idle', busy: 0, chats: [], kept: 1, capped: false })
    expect(sleep).not.toHaveBeenCalled()
    expect(installSteps()).toEqual([
      expect.objectContaining({ step: 'start', busy: 0, kept: 1, kept_sessions: CHAT }),
      expect.objectContaining({ step: 'go', busy: 0, kept: 1, kept_sessions: CHAT })
    ])
  })

  it('past the cap, goes at the first moment the cut chat is in no tool call (BAD-1261)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    await rig.workingSend()
    const events = rig.providerEvents()
    events.appendItem(
      TURN,
      { kind: 'turn', turnId: 'long-build', state: 'running' },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    events.appendItem(TOOL, RUNNING_TOOL, { turnScope: IN_TURN })
    await rig.host.flushStreamedEvents(CHAT)
    const sleep = vi.fn(async () => undefined)
    const pass = () => waitForServerInstall(cliContext({ wait: '0', source: 'dev-lane' }), sleep)

    // The lane asks again every half hour; the hold clock runs across its calls.
    expect(await pass()).toMatchObject({ outcome: 'gave-up', busy: 1, deferredMinutes: 0 })
    vi.setSystemTime(minutesIn(60))
    expect(await pass()).toMatchObject({ outcome: 'gave-up', capped: false, deferredMinutes: 60 })
    // Past the 120-minute default cap the chat still holds it while its tool call runs.
    vi.setSystemTime(minutesIn(121))
    expect(await pass()).toMatchObject({
      outcome: 'gave-up',
      busy: 1,
      capped: true,
      capMinutes: 120,
      deferredMinutes: 121,
      chats: [expect.objectContaining({ sessionId: CHAT })]
    })

    const output = { head: 'build ok', byteLength: 8, digest: 'fixture-digest', truncated: false }
    events.appendItem(TOOL, { ...RUNNING_TOOL, state: 'completed', output }, { turnScope: IN_TURN })
    await rig.host.flushStreamedEvents(CHAT)
    vi.setSystemTime(minutesIn(122))
    const went = await pass()

    expect(listForkBusyTurns()).toEqual([expect.objectContaining({ sessionId: CHAT })])
    expect(went).toMatchObject({
      outcome: 'idle',
      busy: 0,
      capped: true,
      passed: [expect.objectContaining({ sessionId: CHAT })]
    })
    expect(installSteps().at(-1)).toMatchObject({
      step: 'go',
      source: 'dev-lane',
      busy: 0,
      capped: true,
      deferred_minutes: 122,
      cap_minutes: 120,
      passed: 1,
      passed_sessions: CHAT
    })
    // The install went: the next one starts a hold of its own.
    expect(await pass()).toMatchObject({ outcome: 'gave-up', capped: false, deferredMinutes: 0 })
  })

  it('a cap of 0 holds the install for as long as the turn runs (BAD-1261)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(0)
    await rig.workingSend()
    const sleep = vi.fn(async () => undefined)
    const settings = { forkServerUpdateInstallCapMinutes: 0 }
    await waitForServerInstall(cliContext({ wait: '0' }, settings), sleep)
    vi.setSystemTime(10 * 60 * MINUTE - 1)
    await waitForServerInstall(cliContext({ wait: '0' }, settings), sleep)
    vi.setSystemTime(10 * 60 * MINUTE)
    expect(await waitForServerInstall(cliContext({ wait: '0' }, settings), sleep)).toMatchObject({
      outcome: 'gave-up',
      busy: 1,
      capped: false,
      capMinutes: 0
    })
  })
})
