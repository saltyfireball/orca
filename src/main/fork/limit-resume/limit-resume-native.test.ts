import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearForkBoundaryCompactionTyped,
  setForkBoundaryCompactionTyped
} from '../boundary-compaction/boundary-compaction-typed'
import {
  cancelLimitResumeNative,
  forkUsageLimitChainLimit,
  forkUsageLimitHeld,
  limitResumeNativeEntries,
  resumeLimitResumeNativeNow,
  setForkLimitResumeSettingsReader,
  type LimitResumeNativeHost
} from './limit-resume-native'
import type { IdleRecoveryChatPort } from '../idle-recovery/idle-recovery-ports'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'

const pause = vi.hoisted(() => ({ engaged: false }))
vi.mock('../pause-all/pause-all-state', () => ({
  isForkPauseAllEngaged: () => pause.engaged,
  forkPauseAllRefusal: () => (pause.engaged ? 'Paused by pause-all: test' : null),
  onForkPauseAllChanged: () => () => {}
}))
afterEach(() => {
  pause.engaged = false
})

afterEach(() => {
  setForkLimitResumeSettingsReader(() => null)
  clearForkBoundaryCompactionTyped()
})

// The saved journal's cut, as the host reads it for a chat: s1 stopped on a limit, s2 did not.
vi.mock(
  '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    readSavedUsageLimitCut: async (_db: unknown, id: string) =>
      id === 's1' ? { turnItemId: 't1', resetsAt: 1000, chain: 0 } : null
  })
)

type State = 'scheduled' | 'cancelled' | 'failed' | 'off'

function host(
  initial: State,
  open: { tabs: string[]; background: string[] } = { tabs: ['s1', 's2'], background: [] }
): LimitResumeNativeHost & { cancel: ReturnType<typeof vi.fn> } {
  let state = initial
  const cancel = vi.fn(async () => {
    state = 'cancelled'
  })
  return {
    cancel,
    deps: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked readSavedUsageLimitCut above never reads the database
      journalDatabase: {} as never,
      store: {
        listVisibleSessionIds: () => open.tabs,
        listBackgroundSessionIds: () => open.background,
        getRecord: (id) => ({ provider: 'claude', conversationName: `Chat ${id}` })
      }
    },
    usageLimitContinue: {
      readState: (_id, cut) =>
        cut ? { turnItemId: cut.turnItemId, resetsAt: 1000, continueAt: 2000, state } : undefined,
      cancel
    }
  }
}

describe('limit resume native hooks', () => {
  it('holds every parked chat while pause-all is engaged (BAD-685)', () => {
    expect(forkUsageLimitHeld('s1')).toBe(false)
    pause.engaged = true
    expect(forkUsageLimitHeld('s1')).toBe(true)
    expect(forkUsageLimitHeld('s2', 10 * 60 * 60_000)).toBe(true)
  })

  it('caps the chain at the setting, never above stock', () => {
    expect(forkUsageLimitChainLimit()).toBe(5)
    setForkLimitResumeSettingsReader(() => ({ forkLimitResumeMaxTries: 2 }))
    expect(forkUsageLimitChainLimit()).toBe(2)
    setForkLimitResumeSettingsReader(() => ({ forkLimitResumeMaxTries: 20 }))
    expect(forkUsageLimitChainLimit()).toBe(5)
  })

  it('holds a chat whose message box has text, unless told not to', () => {
    expect(forkUsageLimitHeld('s1')).toBe(false)
    setForkBoundaryCompactionTyped(1, ['s1'])
    expect(forkUsageLimitHeld('s1')).toBe(true)
    expect(forkUsageLimitHeld('s2')).toBe(false)
    setForkLimitResumeSettingsReader(() => ({ forkLimitResumeHoldWhileTyping: false }))
    expect(forkUsageLimitHeld('s1')).toBe(false)
  })

  it('lists the chats the stock continue parked, by their row', async () => {
    const rows = new Map([['s1', { paneKey: 'p:1', worktreeId: 'w', title: 'Fix it' }]])
    expect(await limitResumeNativeEntries(host('scheduled'), rows)).toEqual([
      expect.objectContaining({ id: 'chat:s1', paneKey: 'p:1', resumeAt: 2000, state: 'parked' })
    ])
    expect(await limitResumeNativeEntries(host('off'), rows)).toEqual([])
    expect(await limitResumeNativeEntries(null, rows)).toEqual([])
  })

  it('lists a tabless chat the stock sweep continues, named by its record (BAD-1366)', async () => {
    const tabless = host('scheduled', { tabs: [], background: ['s1'] })
    expect(await limitResumeNativeEntries(tabless, new Map())).toEqual([
      expect.objectContaining({ id: 'chat:s1', paneKey: 'chat:s1', title: 'Chat s1' })
    ])
  })

  it('cancels through the stock cancel', async () => {
    const live = host('scheduled')
    expect(await cancelLimitResumeNative(live, 's1')).toBe(true)
    expect(live.cancel).toHaveBeenCalledWith({ sessionId: 's1', turnItemId: 't1', resetsAt: 1000 })
    expect(await cancelLimitResumeNative(live, 's2')).toBe(false)
  })

  it('resumes now only an idle chat with no draft', async () => {
    const send = vi.fn(async () => 'queued' as const)
    const port: IdleRecoveryChatPort = {
      read: (id) =>
        id === 'busy'
          ? { fence: 1, loaded: true, inTurn: true }
          : { fence: 2, loaded: true, inTurn: false },
      send
    }
    expect(await resumeLimitResumeNativeNow(port, 'busy')).toBe('refused')
    expect(await resumeLimitResumeNativeNow(port, 's1')).toBe('sent')
    expect(send).toHaveBeenCalledWith('s1', NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE, 2)
    setForkBoundaryCompactionTyped(1, ['s1'])
    expect(await resumeLimitResumeNativeNow(port, 's1')).toBe('refused')
  })
})
