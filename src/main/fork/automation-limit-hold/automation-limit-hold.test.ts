// Automation limit hold (BAD-1332) through the real wiring: a real store and AutomationService on its
// scheduler tick, the real dispatch request and launch runner, and the hold bound by
// bindForkAutomationLimitHold to a runtime whose accounts snapshot says the account is at its limit
// or signed out.
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AutomationService } from '../../automations/automation-service'
// Loaded up front: the service imports it lazily, which fake timers would never let settle.
import '../../automations/dispatch/automation-dispatch-request'
import { createBotAutomationDispatcher } from '../../automations/bot-automation-launch'
import {
  fakeResults,
  fakeSessions,
  seedBot,
  seedBotAutomation
} from '../../automations/bot-automation.test-fixture'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import { botHomeSwitchKey } from '#shared/bots/settings/bot-agent-setup'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { Store } from '../../persistence/loading-store/store'
// v1.4.290 spreads each hourly run up to 3 minutes past its slot.
import { SCHEDULED_START_WINDOW_MS } from '../../../shared/automations/scheduling/automation-schedule-spread'
import {
  AUTOMATION_HELD_CODE,
  AUTOMATION_SIGNED_OUT_CODE,
  AUTOMATION_SIGNED_OUT_SWITCH_OFF_AFTER
} from '../../../shared/fork/automation-limit-hold'
import { bindForkAutomationLimitHold } from './automation-limit-hold-host'
import { setForkAutomationLimitHoldPorts } from './automation-limit-hold'
import { withFlatParts } from '../flat-runtime.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

const pause = vi.hoisted(() => ({ engaged: false }))
vi.mock('../pause-all/pause-all-state', () => ({
  forkPauseAllRefusal: () => (pause.engaged ? 'Paused by pause-all: test' : null)
}))

const chatHost = vi.hoisted((): { store?: object; savedAgentPick?: { agent: string } } => ({}))
vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () =>
    chatHost.store && {
      deps: {
        store: chatHost.store,
        resolveDefaultTargetSelection: () => chatHost.savedAgentPick
      }
    },
  onStructuredAgentSessionHostChanged: () => () => {}
}))

const HOUR = 60 * 60_000
const RESET = Date.parse('2026-11-09T10:30:00Z')

type Account = { spent: boolean; needsSignIn: boolean; codexSpent?: boolean }

function snapshot(account: Account) {
  return {
    claude: {
      activeAccountId: 'acct-1',
      accounts: [
        {
          id: 'acct-1',
          email: 'night-owl@example.com',
          displayName: 'Night owl',
          authMethod: 'subscription-oauth',
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1,
          ...(account.needsSignIn ? { needsSignIn: true } : {})
        }
      ]
    },
    codex: { activeAccountId: null, accounts: [] },
    rateLimits: {
      claude: {
        status: 'ok',
        session: { usedPercent: account.spent ? 100 : 10, resetsAt: RESET, windowMinutes: 300 },
        weekly: null,
        monthly: null,
        extraUsage: null,
        updatedAt: Date.now()
      },
      codex:
        account.codexSpent === undefined
          ? null
          : {
              status: 'ok',
              session: {
                usedPercent: account.codexSpent ? 100 : 10,
                resetsAt: RESET,
                windowMinutes: 300
              },
              weekly: null,
              updatedAt: Date.now()
            },
      inactiveClaudeAccounts: [],
      inactiveCodexAccounts: []
    }
  }
}

async function setup(account: Account) {
  const store = await createStore()
  store.addRepo({ id: 'r1', path: '/repo', displayName: 'test', badgeColor: '#fff', addedAt: 1 })
  const automation = store.createAutomation({
    name: 'Hourly sweep',
    prompt: 'Sweep the inbox',
    agentId: 'claude',
    projectId: 'r1',
    workspaceMode: 'existing',
    workspaceId: 'r1::wt1',
    timezone: 'UTC',
    rrule: '0 * * * *',
    dtstart: new Date('2026-11-09T00:00:00Z').getTime()
  })
  const launch = vi.fn(async () => ({ workspaceId: 'wt-1', terminalSessionId: 'tab-1' }))
  const service = new AutomationService(store, {
    terminalLauncher: { launch, available: () => true }
  })
  const ownerNotices: { title: string; body: string }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what the hold's host reads
  const runtime = withFlatParts({
    accounts: { getSnapshot: async () => snapshot(account) },
    bots: { list: () => [] },
    mobileNotifications: {
      dispatchOwnerNotice: (notice: { title: string; body: string }) => ownerNotices.push(notice)
    },
    requireStore: () => store
  }) as unknown as OrcaRuntimeService
  bindForkAutomationLimitHold(service, store, runtime)
  return { store, automation, launch, service, ownerNotices }
}

type ChatRecord = {
  provider: string
  stagedTargetSelection?: { agent: string; options: object }
  conversationCommand?: { command: string; phase: string; replacementSessionId: string }
}

/** A bot on Claude whose Home has Codex picked and confirmed, with nothing sent since; `chats` are
 *  its chats in place of that Home. */
async function botSetup(
  account: Account,
  target: Partial<AutomationBotTarget> = {},
  chats?: Record<string, ChatRecord>
) {
  const store = await createStore()
  const bot = seedBot(store, { agent: 'claude', chatAgent: 'claude', chatSessionId: 'home-1' })
  const automation = seedBotAutomation(store, bot, target, { timezone: 'UTC', rrule: '0 * * * *' })
  const getRecord = (id: string) => {
    const location = { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) }
    if (chats) {
      return chats[id] ? { location, ...chats[id] } : null
    }
    return id === 'home-1'
      ? {
          provider: 'claude',
          location,
          confirmedHomeKey: botHomeSwitchKey(bot, 'codex'),
          stagedTargetSelection: { agent: 'codex', options: {} }
        }
      : null
  }
  chatHost.store = {
    deletedChats: { hasSession: () => false },
    getRecord,
    getConversation: getRecord
  }
  const sessions = fakeSessions()
  const service = new AutomationService(store, {
    botDispatcher: createBotAutomationDispatcher(
      sessions,
      fakeResults().results,
      undefined,
      () => BOT_WORK_CHOICE_DEFAULTS
    )
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what the hold's host reads
  const runtime = withFlatParts({
    accounts: { getSnapshot: async () => snapshot(account) },
    bots: { list: () => [bot] },
    ensureStructuredAgentSessionHost: async () => {},
    requireStore: () => store
  }) as unknown as OrcaRuntimeService
  bindForkAutomationLimitHold(service, store, runtime)
  service.start()
  await vi.advanceTimersByTimeAsync(SCHEDULED_START_WINDOW_MS + 60_000)
  service.stop()
  return {
    startedOn: sessions.startConversation.mock.calls.map(([runBot]) => runBot.agent),
    sentTo: [
      ...sessions.sendToChat.mock.calls.map(() => 'home'),
      ...sessions.sendToBotChat.mock.calls.map(([, chatId]) => chatId)
    ],
    codes: runsOf(store, automation.id).map((run) => run.errorCode ?? null),
    errors: runsOf(store, automation.id).map((run) => run.error ?? '')
  }
}

function runsOf(store: Store, id: string) {
  return [...store.listAutomationRuns(id)].sort((a, b) => a.createdAt - b.createdAt)
}

describe('automation limit hold', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-automation-limit-hold-test-'))
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval'] })
    vi.setSystemTime(new Date('2026-11-09T07:59:30Z'))
    pause.engaged = false
  })

  afterEach(async () => {
    setForkAutomationLimitHoldPorts(null)
    chatHost.store = undefined
    chatHost.savedAgentPick = undefined
    await closeTestStores()
    vi.useRealTimers()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('holds every slot at a known limit in one row and fires one run at the reset', async () => {
    const { store, automation, launch, service } = await setup({ spent: true, needsSignIn: false })
    service.start()
    // 08:00, 09:00 and 10:00 come due while the account is spent until 10:30.
    await vi.advanceTimersByTimeAsync(2 * HOUR + 30 * 60_000)
    expect(launch).not.toHaveBeenCalled()
    const held = runsOf(store, automation.id)
    expect(held).toHaveLength(1)
    expect(held[0]).toMatchObject({
      status: 'skipped_unavailable',
      errorCode: AUTOMATION_HELD_CODE,
      errorParams: { resetsAt: RESET, account: 'Night owl' },
      occurrenceCount: 3
    })
    expect(held[0]?.error).toMatch(
      /^Held: Night owl is at its usage limit until .+ fires this run once then\.$/
    )

    // Past the reset (and its margin) the hold fires once; the 11:00 slot is an ordinary run.
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(launch).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(25 * 60_000)
    expect(launch).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(launch).toHaveBeenCalledTimes(2)
    const after = runsOf(store, automation.id)
    expect(after.map((run) => run.status)).toEqual([
      'skipped_unavailable',
      'dispatched',
      'dispatched'
    ])
    expect(after[1]?.trigger).toBe('scheduled')
    service.stop()
  })

  it('lets Pause all refuse first, and keeps a held run held until it lifts', async () => {
    const { store, automation, launch, service } = await setup({ spent: true, needsSignIn: false })
    pause.engaged = true
    service.start()
    await vi.advanceTimersByTimeAsync(SCHEDULED_START_WINDOW_MS)
    expect(runsOf(store, automation.id)[0]?.error).toContain('Paused by pause-all')

    // 09:00 is held and 10:00 folds into it.
    pause.engaged = false
    await vi.advanceTimersByTimeAsync(2 * HOUR)
    expect(runsOf(store, automation.id).at(-1)).toMatchObject({
      errorCode: AUTOMATION_HELD_CODE,
      occurrenceCount: 2
    })

    // Pause all is on again when the reset comes: nothing fires while it stays on.
    pause.engaged = true
    await vi.advanceTimersByTimeAsync(RESET - Date.now() + 5 * 60_000)
    expect(launch).not.toHaveBeenCalled()
    pause.engaged = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(launch).toHaveBeenCalledTimes(1)
    service.stop()
  })

  it("never holds a person's own Run now", async () => {
    const { store, automation, launch, service } = await setup({ spent: true, needsSignIn: false })
    await service.runNow(automation.id)
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1))
    expect(runsOf(store, automation.id)[0]?.status).toBe('dispatched')
  })

  it('skips each signed-out run with the reason, switches off after a few and tells the owner once', async () => {
    const { store, automation, launch, service, ownerNotices } = await setup({
      spent: false,
      needsSignIn: true
    })
    service.start()
    await vi.advanceTimersByTimeAsync(5 * HOUR)
    expect(launch).not.toHaveBeenCalled()
    const runs = runsOf(store, automation.id)
    expect(runs).toHaveLength(AUTOMATION_SIGNED_OUT_SWITCH_OFF_AFTER)
    for (const run of runs) {
      expect(run).toMatchObject({
        status: 'skipped_unavailable',
        errorCode: AUTOMATION_SIGNED_OUT_CODE
      })
      expect(run.error).toMatch(/^Skipped: Night owl is signed out\./)
    }
    expect(store.listAutomations().find((entry) => entry.id === automation.id)?.enabled).toBe(false)
    expect(ownerNotices).toHaveLength(1)
    expect(ownerNotices[0]?.title).toBe('Hourly sweep switched off: its account is signed out')
    service.stop()
  })

  // Upstream v1.4.324 tries a slot whose agent failed to start again within the hour.
  it.each([
    ['signed out', { spent: false, needsSignIn: true }, 1],
    ['at its limit', { spent: true, needsSignIn: false }, 2]
  ])("waits with a failed start's retries while the account is %s", async (_label, next, rows) => {
    const account = { spent: false, needsSignIn: false }
    const { store, automation, launch, service, ownerNotices } = await setup(account)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: setup types the launch without its completion
    launch.mockResolvedValue({
      workspaceId: 'wt-1',
      terminalSessionId: 'tab-1',
      completion: Promise.resolve({
        status: 'dispatch_failed',
        error: 'Claude could not start.',
        notStarted: true,
        retryableStartFailure: true
      })
    } as never)
    service.start()
    // The slot starts somewhere in its window; the account changes before the first retry is due.
    while (launch.mock.calls.length === 0) {
      await vi.advanceTimersByTimeAsync(1_000)
    }
    Object.assign(account, next)
    await vi.advanceTimersByTimeAsync(50 * 60_000)
    expect(launch).toHaveBeenCalledTimes(1)
    expect(runsOf(store, automation.id)).toHaveLength(rows)
    expect(store.listAutomations().find((entry) => entry.id === automation.id)?.enabled).toBe(true)
    expect(ownerNotices).toEqual([])
    service.stop()
  })

  // BAD-2253: the bot's saved agent is Claude, and its next run starts on the Codex picked in Home
  // unless the automation has an agent of its own.
  const own = { agentSetup: { agent: 'claude' as const } }
  it.each([
    ['starts on the Codex picked in Home', 'claude', {}, ['codex'], null],
    ['is held for the Codex picked in Home', 'codex', {}, [], AUTOMATION_HELD_CODE],
    ['is held for its own agent', 'claude', own, [], AUTOMATION_HELD_CODE],
    ['starts on its own agent', 'codex', own, ['claude'], null]
  ])('a bot run %s while %s is at its limit', async (_what, spent, target, startedOn, code) => {
    const account = {
      spent: spent === 'claude',
      codexSpent: spent === 'codex',
      needsSignIn: false
    }
    expect(await botSetup(account, target)).toMatchObject({ startedOn, codes: [code] })
  })

  // BAD-2359: the automation and its bot are saved on Claude; the chat the run goes into is not.
  const inHome = { runsIn: 'chat' as const }
  const inChosen = { runsIn: 'chat' as const, chat: { sessionId: 'chat-2' } }
  const onCodex = { provider: 'codex' }
  const onClaude = { provider: 'claude' }
  const pickedCodex = { ...onClaude, stagedTargetSelection: { agent: 'codex', options: {} } }
  const cleared = {
    ...onClaude,
    conversationCommand: {
      command: 'clear',
      phase: 'committed',
      replacementSessionId: 'chat-3'
    }
  }
  describe.each([
    ['a Home on Codex', inHome, { 'home-1': onCodex }, 'home'],
    ['a Home with Codex picked for its next message', inHome, { 'home-1': pickedCodex }, 'home'],
    ['a chosen chat on Codex', inChosen, { 'home-1': onClaude, 'chat-2': onCodex }, 'chat-2'],
    [
      'a chosen chat that runs on Codex since /clear',
      inChosen,
      { 'home-1': onClaude, 'chat-2': cleared, 'chat-3': onCodex },
      'chat-2'
    ]
  ])('a run into %s', (_what, target, chats, to) => {
    it('starts while the saved Claude is at its limit', async () => {
      const spent = { spent: true, codexSpent: false, needsSignIn: false }
      expect(await botSetup(spent, target, chats)).toMatchObject({ sentTo: [to], codes: [null] })
    })

    it('is held and names Codex while Codex is at its limit', async () => {
      const spent = { spent: false, codexSpent: true, needsSignIn: false }
      const held = await botSetup(spent, target, chats)
      expect(held).toMatchObject({ sentTo: [], codes: [AUTOMATION_HELD_CODE] })
      expect(held.errors[0]).toMatch(/^Held: Codex \(System default\) is at its usage limit/)
    })
  })

  it('a run into a chat that moves to the saved agent at its next message is asked about that agent', async () => {
    chatHost.savedAgentPick = { agent: 'claude' }
    const spent = { spent: true, codexSpent: false, needsSignIn: false }
    expect(await botSetup(spent, inHome, { 'home-1': onCodex })).toMatchObject({
      sentTo: [],
      codes: [AUTOMATION_HELD_CODE]
    })
  })

  it('a run whose Home is not made yet is asked about the saved agent, which the Home starts on', async () => {
    const spent = { spent: true, codexSpent: false, needsSignIn: false }
    expect(await botSetup(spent, inHome, {})).toMatchObject({
      sentTo: [],
      codes: [AUTOMATION_HELD_CODE]
    })
  })

  it('fires a hold recorded before a restart at its reset', async () => {
    const first = await setup({ spent: true, needsSignIn: false })
    first.service.start()
    await vi.advanceTimersByTimeAsync(SCHEDULED_START_WINDOW_MS)
    first.service.stop()
    setForkAutomationLimitHoldPorts(null)
    expect(runsOf(first.store, first.automation.id)[0]?.errorCode).toBe(AUTOMATION_HELD_CODE)

    // A new service on the same store, as after a restart; it binds the hold again.
    const launch = vi.fn(async () => ({ workspaceId: 'wt-1', terminalSessionId: 'tab-1' }))
    const service = new AutomationService(first.store, {
      terminalLauncher: { launch, available: () => true }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what the hold's host reads
    const runtime = withFlatParts({
      accounts: { getSnapshot: async () => snapshot({ spent: false, needsSignIn: false }) },
      bots: { list: () => [] },
      requireStore: () => first.store
    }) as unknown as OrcaRuntimeService
    bindForkAutomationLimitHold(service, first.store, runtime)
    await vi.advanceTimersByTimeAsync(RESET - Date.now() + 2 * 60_000)
    expect(launch).toHaveBeenCalledTimes(1)
  })
})
