// @orca-isolated-worker the launch queue, the launch hold and the memory sample keep one state per process.
// BAD-1523: a new chat's first start while memory reads low, through the real wiring: memory truth's
// sample and settings, its launch hold, the app's launch queue and the native chat hook every new
// chat's start passes (a bot request with --chat new, a quick task, a bot automation run in a new
// chat). Faked: the memory reader (a laptop whose swap is full and flat at warn pressure), the chat
// host's record store and the agent start itself.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ForkGlobalSettings } from '../../../shared/fork/fork-global-settings'
import {
  FORK_MEMORY_SWAP_GROWTH_HOLD_MS,
  FORK_MEMORY_WARN_HOLD_MS,
  type ForkSystemMemory
} from '../../../shared/fork/memory-truth'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import {
  agentQueueGate,
  forkAgentQueueCancel,
  installForkAgentQueue
} from '../agent-queue/agent-queue-service'
import { withForkNewChatWait } from '../agent-queue/new-chat-wait'
import { forkAgentQueueClaimStart } from '../agent-queue/agent-queue-native-hook'
import { withAutomationRunCloseDecisions } from '../automation-run-close/automation-run-close-decisions'
import { quickTaskService } from '../quick-task/quick-task-service'
import { installForkMemoryLaunchHold } from './memory-launch-hold'
import {
  installForkMemorySettingsReader,
  sampleForkSystemMemory,
  setForkSystemMemoryReaderForTests
} from './pressure-state'

const GB = 1024 ** 3
const SETTINGS: ForkGlobalSettings = {
  forkAgentQueueEnabled: true,
  forkMemoryPauseLaunches: true
}
let memory: Pick<ForkSystemMemory, 'pressure' | 'swapUsed'> = {
  pressure: 'warn',
  swapUsed: 31 * GB
}
let uninstallHold: (() => void) | null = null

/** A new reading, past the 2 s window in which a sample is reused. */
async function sample(next: Partial<typeof memory> = {}): Promise<void> {
  memory = { ...memory, ...next }
  vi.setSystemTime(Date.now() + 2_500)
  await sampleForkSystemMemory(Date.now())
}

let chats = 0

/** A chat that never ran a provider: its start is a new launch, not a resume. Each test's chat
 *  has its own id, as the gate keeps a verdict per chat. */
function newChatStart(name: string) {
  const sessionId = `${name}-${++chats}`
  const started = vi.fn(async () => ({ ok: true as const }))
  const context = {
    deps: { store: { getRecord: () => ({ providerHandleChain: [] }) } },
    sessions: new Map(),
    serialize: (_id: string, run: () => Promise<unknown>) => run()
  }
  const claim = forkAgentQueueClaimStart(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these three fields.
    context as never,
    sessionId,
    () => started(),
    () => ({ outcome: started() })
  )
  void claim.outcome.catch(() => undefined)
  return { sessionId, started, outcome: claim.outcome }
}

/** The 2 s queue poll and memory samples, run as the app's timers would. */
async function advance(ms: number): Promise<void> {
  const step = 5_000
  for (let passed = 0; passed < ms; passed += step) {
    await vi.advanceTimersByTimeAsync(Math.min(step, ms - passed))
    await sample()
  }
}

// One fake clock for the file: the queue keeps the clock it was built with.
beforeAll(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_800_000_000_000)
})
afterAll(() => {
  vi.useRealTimers()
})

beforeEach(async () => {
  memory = { pressure: 'warn', swapUsed: 31 * GB }
  setForkSystemMemoryReaderForTests(async () => ({
    total: 36 * GB,
    used: 30 * GB,
    compressed: 6 * GB,
    swapUsed: memory.swapUsed,
    swapTotal: 32 * GB,
    pressure: memory.pressure,
    sampledAt: Date.now()
  }))
  installForkMemorySettingsReader(() => SETTINGS)
  installForkAgentQueue(() => SETTINGS, { ptys: () => undefined, ptyIdOfHandle: () => undefined })
  uninstallHold = installForkMemoryLaunchHold()
  agentQueueGate()
  await sample()
})

afterEach(() => {
  for (const entry of agentQueueGate().entries()) {
    forkAgentQueueCancel(entry.id)
  }
  uninstallHold?.()
  uninstallHold = null
  setForkSystemMemoryReaderForTests(null)
  installForkMemorySettingsReader(() => null)
})

describe('a new chat while memory reads low (BAD-1523)', () => {
  it.each(['a bot request with --chat new', 'a quick task', 'a bot automation run in a new chat'])(
    'from %s, takes its first turn after the warn hold instead of waiting for good',
    async () => {
      const chat = newChatStart('new-chat')
      await vi.advanceTimersByTimeAsync(0)
      expect(chat.started).not.toHaveBeenCalled()
      expect(agentQueueGate().entries()[0]).toMatchObject({
        sessionId: chat.sessionId,
        heldReason: 'memory is low'
      })
      await advance(FORK_MEMORY_WARN_HOLD_MS + 5_000)
      expect(chat.started).toHaveBeenCalledTimes(1)
      await expect(chat.outcome).resolves.toEqual({ ok: true })
      expect(agentQueueGate().entries()).toEqual([])
    }
  )

  it('swap that is full but not growing holds nothing: the chat starts at once', async () => {
    await sample({ pressure: 'normal' })
    const chat = newChatStart('swap-full')
    await vi.advanceTimersByTimeAsync(0)
    expect(chat.started).toHaveBeenCalledTimes(1)
  })

  it('growing swap holds a new chat at most its limit', async () => {
    await sample({ pressure: 'normal', swapUsed: 10 * GB })
    await vi.advanceTimersByTimeAsync(5_000)
    await sample({ swapUsed: 12 * GB })
    const chat = newChatStart('swap-growing')
    await vi.advanceTimersByTimeAsync(0)
    expect(chat.started).not.toHaveBeenCalled()
    await advance(FORK_MEMORY_WARN_HOLD_MS + 5_000)
    expect(chat.started).not.toHaveBeenCalled()
    await advance(FORK_MEMORY_SWAP_GROWTH_HOLD_MS)
    expect(chat.started).toHaveBeenCalledTimes(1)
  })

  it('critical pressure still holds past every limit, and the start goes once it eases', async () => {
    await sample({ pressure: 'critical' })
    const chat = newChatStart('critical')
    await advance(FORK_MEMORY_SWAP_GROWTH_HOLD_MS + 10_000)
    expect(chat.started).not.toHaveBeenCalled()
    await sample({ pressure: 'normal' })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(chat.started).toHaveBeenCalledTimes(1)
  })

  it('tells the sender: the bot request receipt, the quick task note and the automation run', async () => {
    expect(withForkNewChatWait('Helper has it.', "Helper's new chat")).toBe(
      "Helper has it. This computer holds new chat starts now (memory is low), so Helper's new chat waits in its agent launch queue for at most 2 minutes before its agent starts."
    )
    const service = quickTaskService({
      settings: () => ({}),
      botsEnabled: () => true,
      listBots: () => [],
      createRouter: async () => ({ id: 'b1', name: 'Router', paused: false }),
      startChat: async () => 'quick-chat',
      cli: 'orca',
      withNewChatWait: withForkNewChatWait
    })
    const submitted = await service.submit({ text: 'fix the build', source: 'cli' })
    expect(submitted.note).toContain("Router's chat waits in its agent launch queue")

    const runChat = newChatStart('run-chat')
    await vi.advanceTimersByTimeAsync(0)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the decoration reads only id and chatSessionId.
    const run = {
      id: 'r1',
      chatSessionId: runChat.sessionId,
      status: 'dispatched'
    } as AutomationRun
    const listed = withAutomationRunCloseDecisions({ runs: [run] }).runs[0]
    expect(listed?.forkLaunchQueued).toMatchObject({
      sessionId: runChat.sessionId,
      heldReason: 'memory is low'
    })

    await sample({ pressure: 'normal' })
    expect(withForkNewChatWait('Helper has it.', "Helper's new chat")).toBe('Helper has it.')
  })
})
