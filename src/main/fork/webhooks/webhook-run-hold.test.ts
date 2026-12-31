// BAD-1592: a delivery to the fork's webhook listener starts its automation as a manual run, which
// is no person's Run now. Through the real listener (a real HTTP POST, signed), the real webhook
// service and store, the real AutomationService and dispatch (the chat start is a fake), the real
// Pause all switch and the real cap scopes and usage ledger: under Pause all or past the cap it is
// skipped with the hook's name, and nothing is caught up after release.
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { createHmac } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { readAgentGuardSettings } from '../../../shared/fork/agent-guards'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { AutomationService } from '../../automations/automation-service'
import { createBotAutomationDispatcher } from '../../automations/bot-automation-launch'
import {
  fakeResults,
  fakeSessions,
  seedBot,
  seedBotAutomation
} from '../../automations/bot-automation.test-fixture'
import type { RpcContext } from '../../runtime/rpc/core'
import { FORK_AGENT_GUARDS_METHODS } from '../../runtime/rpc/methods/fork/fork-agent-guards'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from '../pause-all/pause-all-state'
import {
  configureAgentGuardScopes,
  loadAgentGuardScopeState
} from '../agent-guards/agent-guards-scopes'
import { automationCapsFile } from '../agent-guards/automation-caps-state'
import {
  forkUsageLedgerObserveClaudeEvent,
  installForkUsageLedgerService
} from '../usage-ledger/usage-ledger-service'
import { assistantFrame } from '../usage-ledger/usage-ledger-fixtures'
import { addForkWebhook, attachForkWebhooks, listForkWebhooks } from './webhook-service'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

const flushes: (() => void)[] = []

// The first run loads the dispatch path with import(); load it here so a test's wait times the run.
beforeAll(async () => {
  await import('../../automations/dispatch/automation-dispatch-request')
})

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-webhook-run-hold-'))
  resetForkPauseAllCacheForTests()
})

afterEach(async () => {
  for (const flush of flushes.splice(0)) {
    flush()
  }
  // A new attach with the listener off stops this test's listener.
  attachForkWebhooks({
    userDataPath: testState.dir,
    runtime: {
      parts: {
        commands: {
          automations: {
            runNow: async () => ({ id: 'none' }),
            ownerPrecondition: () => null
          }
        },
        host: { requireStore: () => ({ getSettings: () => ({}) }) }
      }
    }
  })
  await writeForkPauseAll(false, { by: 'test' })
  resetForkPauseAllCacheForTests()
  await closeTestStores()
  removeTreeSync(testState.dir)
})

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

async function setup(beforeRun?: () => void) {
  const store = createStore()
  const bot = seedBot(store, { name: 'Ledger' })
  const automation = seedBotAutomation(store, bot, {}, { name: 'Deploy check' })
  const sessions = fakeSessions()
  const service = new AutomationService(store, {
    tickMs: 60_000,
    botDispatcher: createBotAutomationDispatcher(
      sessions,
      fakeResults().results,
      undefined,
      () => BOT_WORK_CHOICE_DEFAULTS
    )
  })
  configureAgentGuardScopes({
    settings: () => readAgentGuardSettings(store.getSettings()),
    store: () => store
  })
  await loadAgentGuardScopeState(automationCapsFile(testState.dir, () => undefined))
  const port = await freePort()
  attachForkWebhooks({
    userDataPath: testState.dir,
    runtime: {
      parts: {
        commands: {
          automations: {
            runNow: (id) => {
              beforeRun?.()
              return service.runNow(id)
            },
            ownerPrecondition: () => null
          }
        },
        host: {
          requireStore: () => ({
            getSettings: () => ({ forkWebhooks: { enabled: true, bindHost: '127.0.0.1', port } }),
            listAutomations: () => store.listAutomations(),
            listAutomationRuns: () => store.listAutomationRuns(),
            getProfileStorageDirectory: () => store.getProfileStorageDirectory()
          })
        }
      }
    }
  })
  const hook = await addForkWebhook({ name: 'release-hook', automationId: automation.id })
  await vi.waitFor(async () =>
    expect((await listForkWebhooks()).listening).toBe(`127.0.0.1:${port}`)
  )

  /** One signed delivery and its answer, with the run it recorded once its dispatch settles. */
  const send = async (payload: unknown = { action: 'completed' }) => {
    const body = JSON.stringify(payload)
    const signature = `sha256=${createHmac('sha256', hook.secret).update(body).digest('hex')}`
    const response = await fetch(`http://127.0.0.1:${port}/hooks/${hook.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
      body
    })
    expect(response.status).toBe(202)
    const answer = (await response.json()) as { runId: string; skipped?: string }
    const run = await settled(answer.runId)
    return { answer, run }
  }
  const settled = async (runId: string) => {
    await vi.waitFor(() => {
      const run = store.listAutomationRuns(automation.id).find((entry) => entry.id === runId)
      expect(run?.status).not.toMatch(/^(pending|dispatching)$/)
    })
    return store.listAutomationRuns(automation.id).find((entry) => entry.id === runId)!
  }
  const deliver = async (payload?: unknown) => (await send(payload)).run
  /** A person's Run now, and the prompt its chat opened with. */
  const runByHand = async (rerunOf?: string) => {
    const run = await settled((await service.runNow(automation.id, undefined, rerunOf)).id)
    expect(run.status).not.toBe('skipped_unavailable')
    return sessions.startConversation.mock.calls.at(-1)![1].text
  }

  /** Sets a $5 daily cap and spends $15 in one finished run's chat. */
  const spendPastTheCap = async () => {
    const cap = FORK_AGENT_GUARDS_METHODS.find((m) => m.name === 'fork.guards.automationCap')!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads no context.
    await cap.handler(cap.params.parse({ id: automation.id, day: 5 }), {} as RpcContext)
    // ast-grep-ignore: test-no-wall-clock -- the run must fall in today's cap window, which the app reads from its own clock.
    const run = store.parts.automations.createAutomationRun(
      store.listAutomations()[0]!,
      Date.now(),
      'scheduled'
    )
    store.parts.automations.updateAutomationRun({
      runId: run.id,
      status: 'dispatched',
      sessionKind: 'chat',
      chatSessionId: 'spent-chat'
    })
    flushes.push(
      installForkUsageLedgerService({
        filePath: join(testState.dir, 'ledger.json'),
        readSettings: () => undefined,
        chatMeta: () => undefined
      })
    )
    forkUsageLedgerObserveClaudeEvent({
      type: 'message',
      sessionId: 'spent-chat',
      message: assistantFrame({ id: 'msg_1', output: 1_000_000 })
    })
  }
  const runs = () => store.listAutomationRuns(automation.id)
  const complete = (runId: string) =>
    store.parts.automations.updateAutomationRun({ runId, status: 'completed' })
  const switchAutomation = (enabled: boolean) => store.updateAutomation(automation.id, { enabled })
  return {
    service,
    sessions,
    send,
    deliver,
    runByHand,
    spendPastTheCap,
    runs,
    complete,
    switchAutomation
  }
}

describe('a webhook delivery (BAD-1592)', () => {
  it('starts nothing under Pause all, names the hook, and is not caught up after release', async () => {
    const { service, sessions, deliver, runs } = await setup()
    await writeForkPauseAll(true, { by: 'test' })
    const held = await deliver()
    expect(held.status).toBe('skipped_unavailable')
    expect(held.error).toMatch(/^Paused by pause-all: nothing unattended starts/)
    expect(held.error).toContain('Webhook "release-hook" asked for this run.')
    expect(sessions.startConversation).not.toHaveBeenCalled()

    const before = runs().length
    await writeForkPauseAll(false, { by: 'test' })
    // ast-grep-ignore: test-no-real-time-wait -- a catch-up would start after the release; nothing signals none.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(runs()).toHaveLength(before)
    expect(sessions.startConversation).not.toHaveBeenCalled()

    const ran = await deliver()
    expect(ran.status).not.toBe('skipped_unavailable')
    expect(sessions.startConversation).toHaveBeenCalledTimes(1)
    service.stop()
  })

  it("is skipped past the automation's spend cap, as a scheduled run is", async () => {
    const { service, sessions, deliver, spendPastTheCap } = await setup()
    await spendPastTheCap()
    const held = await deliver()
    expect(held.status).toBe('skipped_unavailable')
    expect(held.error).toMatch(/daily spend cap of \$5\.00/)
    expect(held.error).toContain('Webhook "release-hook"')
    expect(sessions.startConversation).not.toHaveBeenCalled()
    service.stop()
  })

  // BAD-1627: the skipped delivery's payload is dropped, so no later run carries it.
  it('under Pause all answers skipped and leaves no payload for a later run', async () => {
    const { service, send, runByHand } = await setup()
    await writeForkPauseAll(true, { by: 'test' })
    const { answer, run } = await send({ marker: 'held-delivery-alpha' })
    expect(run.status).toBe('skipped_unavailable')
    expect(run.error).toContain('Webhook "release-hook" asked for this run.')
    expect(answer.skipped).toBe('Pause all is engaged')
    expect(answer.runId).toBe(run.id)
    await writeForkPauseAll(false, { by: 'test' })

    expect(await runByHand()).not.toContain('held-delivery-alpha')
    expect(await runByHand()).not.toContain('<webhook-payload')
    service.stop()
  })

  it('under Pause all leaves nothing for the first delivery after release', async () => {
    const { service, sessions, send } = await setup()
    await writeForkPauseAll(true, { by: 'test' })
    await send({ marker: 'held-delivery-alpha' })
    await writeForkPauseAll(false, { by: 'test' })
    const { answer } = await send({ marker: 'live-delivery-beta' })
    expect(answer.skipped).toBeUndefined()
    const prompt = sessions.startConversation.mock.calls.at(-1)![1].text
    expect(prompt).toContain('live-delivery-beta')
    expect(prompt).not.toContain('held-delivery-alpha')
    service.stop()
  })

  it('past the cap answers skipped and leaves no payload for a later run', async () => {
    const { service, send, runByHand, spendPastTheCap } = await setup()
    await spendPastTheCap()
    const { answer, run } = await send({ marker: 'capped-delivery-gamma' })
    expect(run.status).toBe('skipped_unavailable')
    expect(answer.skipped).toBe('the automation is past its spend cap')

    expect(await runByHand()).not.toContain('capped-delivery-gamma')
    service.stop()
  })

  it('drops the payload when Pause all is engaged after the delivery was taken', async () => {
    let engage = false
    const { service, send, runByHand } = await setup(() => {
      if (engage) {
        // Engaged in memory at once; the test may end before the file write lands.
        void writeForkPauseAll(true, { by: 'test' }).catch(() => undefined)
      }
    })
    engage = true
    const { run } = await send({ marker: 'late-held-delta' })
    engage = false
    expect(run.status).toBe('skipped_unavailable')
    expect(run.error).toContain('Webhook "release-hook" asked for this run.')
    await writeForkPauseAll(false, { by: 'test' })

    expect(await runByHand()).not.toContain('late-held-delta')
    service.stop()
  })

  it('carries the payload of a delivery that starts a run', async () => {
    const { service, sessions, send } = await setup()
    const { answer, run } = await send({ marker: 'started-delivery-epsilon' })
    expect(answer.skipped).toBeUndefined()
    expect(run.status).not.toBe('skipped_unavailable')
    expect(sessions.startConversation.mock.calls.at(-1)![1].text).toContain(
      'started-delivery-epsilon'
    )
    service.stop()
  })

  // BAD-2166: a person's Rerun has the first run's payload; their plain Run now does not.
  it("hands the payload to the run's Rerun", async () => {
    const { service, send, runByHand, complete } = await setup()
    const { run } = await send({ marker: 'rerun-delivery-theta' })
    complete(run.id)
    expect(await runByHand()).not.toContain('rerun-delivery-theta')
    const prompt = await runByHand(run.id)
    expect(prompt).toContain('rerun-delivery-theta')
    expect(prompt).toContain('trust="untrusted"')
    expect(prompt).toContain(`[Orca: this retries run ${run.id}`)
    service.stop()
  })

  // BAD-1685: off means off; a switched-off automation's hook starts nothing.
  it('starts nothing for a switched-off automation and leaves no payload', async () => {
    const { service, sessions, send, runByHand, switchAutomation } = await setup()
    switchAutomation(false)
    const { answer, run } = await send({ marker: 'off-delivery-zeta' })
    expect(answer.skipped).toBe('the automation is switched off')
    expect(run.status).toBe('skipped_unavailable')
    expect(run.error).toContain('switched off')
    expect(run.error).toContain('Webhook "release-hook" asked for this run.')
    expect(sessions.startConversation).not.toHaveBeenCalled()
    expect((await listForkWebhooks()).hooks[0]!.lastDelivery?.result).toBe(
      `skipped run ${run.id}: the automation is switched off`
    )

    // A person's own Run now on the switched-off automation is unchanged, and carries no payload.
    expect(await runByHand()).not.toContain('off-delivery-zeta')

    switchAutomation(true)
    const after = await send({ marker: 'on-delivery-eta' })
    expect(after.answer.skipped).toBeUndefined()
    expect(after.run.status).not.toBe('skipped_unavailable')
    expect(sessions.startConversation.mock.calls.at(-1)![1].text).toContain('on-delivery-eta')
    service.stop()
  })
})
