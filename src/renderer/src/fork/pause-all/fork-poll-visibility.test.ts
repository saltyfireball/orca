// BAD-1199: the always-on fork pollers (pause-all every 5 s, worker archive every 60 s) stop while
// the window is hidden and slow down behind another app. Runs the real subscribe / start wiring
// with the window-visibility helper, a stubbed document and fake timers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const callRuntimeRpc = vi.fn()
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpc(...args)
}))
const readStatus = vi.fn()
vi.mock('../worker-archive/worker-archive-client', () => ({
  readForkWorkerArchiveStatus: () => readStatus(),
  reportForkWorkspaceFocus: vi.fn()
}))
vi.mock('../worker-archive/worker-archive-store', () => ({ setWorkerArchiveStatus: vi.fn() }))
vi.mock('@/store', () => ({ useAppStore: vi.fn() }))
const focused = vi.fn(() => true)
vi.mock('@/attention/orca-window-foreground-focus', () => ({
  isOrcaWindowForegroundFocused: () => focused()
}))

let visibility = 'visible'
let onVisibility: (() => void) | null = null

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
  callRuntimeRpc.mockReset().mockResolvedValue({ state: { engaged: false } })
  readStatus.mockReset().mockResolvedValue({})
  focused.mockReturnValue(true)
  visibility = 'visible'
  onVisibility = null
  vi.stubGlobal('document', {
    get visibilityState() {
      return visibility
    },
    addEventListener: (name: string, fn: () => void) => {
      if (name === 'visibilitychange') {
        onVisibility = fn
      }
    },
    removeEventListener: () => {
      onVisibility = null
    }
  })
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
}

describe('pause-all poll', () => {
  it('reads every 5 s while shown, none while hidden, again when shown', async () => {
    const { subscribeForkPauseAll } = await import('./use-fork-pause-all')
    const stop = subscribeForkPauseAll(() => undefined)
    expect(callRuntimeRpc).toHaveBeenCalledTimes(1)
    await advance(10_000)
    expect(callRuntimeRpc).toHaveBeenCalledTimes(3)

    visibility = 'hidden'
    onVisibility?.()
    await advance(60_000)
    expect(callRuntimeRpc).toHaveBeenCalledTimes(3)

    visibility = 'visible'
    onVisibility?.()
    expect(callRuntimeRpc).toHaveBeenCalledTimes(4)
    stop()
    await advance(60_000)
    expect(callRuntimeRpc).toHaveBeenCalledTimes(4)
  })

  it('reads a quarter as often behind another app', async () => {
    focused.mockReturnValue(false)
    const { subscribeForkPauseAll } = await import('./use-fork-pause-all')
    const stop = subscribeForkPauseAll(() => undefined)
    await advance(60_000)
    // 60 s at 20 s: the first read plus three more, against thirteen at 5 s.
    expect(callRuntimeRpc.mock.calls.length).toBeLessThanOrEqual(4)
    stop()
  })
})

describe('worker archive status poll', () => {
  it('reads every 60 s while shown and stops while hidden', async () => {
    const { startWorkerArchiveStatusPoll } =
      await import('../worker-archive/ForkWorkerArchiveReporter')
    const stop = startWorkerArchiveStatusPoll()
    expect(readStatus).toHaveBeenCalledTimes(1)
    await advance(120_000)
    expect(readStatus).toHaveBeenCalledTimes(3)
    visibility = 'hidden'
    onVisibility?.()
    await advance(600_000)
    expect(readStatus).toHaveBeenCalledTimes(3)
    stop()
  })
})
