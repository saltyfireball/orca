// BAD-1946: the agent guards judge a chat's turn start with one tail read. On a loaded machine the
// host can refuse that read as retryable "unavailable history" while the starting chat's live work
// moves, which left a person's continue paused until the next sweep. The settled read asks again
// for that refusal only; any other refusal or error still throws at once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AgentSessionRefusalError,
  agentSessionRefusalError
} from '../../shared/agent-session/failures/agent-session-wire-refusals'
import { journalOpenRefusalError } from '../native-chat/agent-session-journal/replay/journal-open-failure'
import { readChatJournalTailSettled } from './chat-journal-tail'

const page = (text: string) => ({ page: { items: [{ text }], submissions: [] } })
const churn = () =>
  journalOpenRefusalError(new Error('live work kept changing while this chat frame was read'))

function hostWith(history: ReturnType<typeof vi.fn>) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read calls only history.
  return { history } as unknown as Parameters<typeof readChatJournalTailSettled>[0]
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('readChatJournalTailSettled', () => {
  it('asks again while the host refuses the tail as retryable, then returns the rows', async () => {
    const history = vi
      .fn()
      .mockRejectedValueOnce(churn())
      .mockRejectedValueOnce(churn())
      .mockResolvedValue(page('Turn started.'))
    const read = readChatJournalTailSettled(hostWith(history), 'made-up-session')
    await vi.runAllTimersAsync()
    await expect(read).resolves.toMatchObject({ items: [{ text: 'Turn started.' }] })
    expect(history).toHaveBeenCalledTimes(3)
  })

  it('throws the refusal once the churn outlasts every retry', async () => {
    const history = vi.fn().mockImplementation(() => Promise.reject(churn()))
    const read = readChatJournalTailSettled(hostWith(history), 'made-up-session')
    const settled = expect(read).rejects.toBeInstanceOf(AgentSessionRefusalError)
    await vi.runAllTimersAsync()
    await settled
    expect(history).toHaveBeenCalledTimes(5)
  })

  it('throws a refusal that is not retryable at once', async () => {
    const corrupt = agentSessionRefusalError('agent_session_journal_unreadable', {
      reason: 'journalCorrupt'
    })
    const history = vi.fn().mockRejectedValue(corrupt)
    await expect(
      readChatJournalTailSettled(hostWith(history), 'made-up-session')
    ).rejects.toBeInstanceOf(AgentSessionRefusalError)
    expect(history).toHaveBeenCalledTimes(1)
  })

  it('throws an error that is no refusal at once', async () => {
    const history = vi.fn().mockRejectedValue(new Error('boom'))
    await expect(readChatJournalTailSettled(hostWith(history), 'made-up-session')).rejects.toThrow(
      'boom'
    )
    expect(history).toHaveBeenCalledTimes(1)
  })
})
