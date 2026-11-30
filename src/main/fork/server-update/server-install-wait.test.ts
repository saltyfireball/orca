// BAD-1211: an outside install (dotfiles orca-server, run by the dev lane) asks the server before it
// restarts it. The real `orca servers install-wait` loop calls the real fork.serverUpdate.installWait
// handler, which reads a real chat host with a chat mid-turn; only the trace sink and the clock
// between checks are stand-ins.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const trace = vi.hoisted(() => ({ record: vi.fn() }))
vi.mock('../../crash-reporting/breadcrumbs/durable-crash-breadcrumb', () => ({
  recordDurableCrashBreadcrumb: trace.record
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
import { SERVER_UPDATE_INSTALL_TRACE } from './server-install-wait'
import { listForkBusyTurns } from './server-update-live'

const CHAT = '5d1e8a36-2c47-4b90-a1f3-6e7c9b0d2a45'

let rig: QueuedMessageTestRig

function cliContext(flags: Record<string, string>): HandlerContext {
  const method = FORK_SERVER_UPDATE_METHODS.find(
    (entry) => entry.name === 'fork.serverUpdate.installWait'
  )!
  const runtime = { requireStore: () => ({ getSettings: () => ({}) }) }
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
    rig = await createQueuedMessageTestRig({ sessionId: CHAT, agent: 'claude' })
    setStructuredAgentSessionHost(rig.host)
  })
  afterEach(async () => {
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
})
