// BAD-936: the custom ACP tests poll the chat's rows; a history read refused as retryable
// "unavailable history" (live work moving under a starting chat on a loaded machine) is not yet,
// not a failure, while any other refusal still fails the poll.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AgentSessionRefusalError,
  agentSessionRefusalError
} from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import { journalOpenRefusalError } from '../../native-chat/agent-session-journal/replay/journal-open-failure'
import { chatRows, until } from './custom-acp.test-fixture'

const registry = vi.hoisted(() => ({ history: vi.fn() }))
vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({ history: registry.history })
}))

const page = (text: string) => ({ page: { items: [{ text }], submissions: [] } })
const churn = () =>
  journalOpenRefusalError(new Error('live work kept changing while this chat frame was read'))

beforeEach(() => {
  registry.history.mockReset()
})

describe('chatRows', () => {
  it('reads as empty while the host refuses history as retryable, and the poll then sees the row', async () => {
    registry.history
      .mockRejectedValueOnce(churn())
      .mockRejectedValueOnce(churn())
      .mockResolvedValue(page('Pebble heard you.'))
    await expect(chatRows('made-up-session')).resolves.toBe('')
    const seen = await until(
      async () => ((await chatRows('made-up-session')).includes('Pebble heard you.') ? true : null),
      'the row after two refused reads'
    )
    expect(seen).toBe(true)
  })

  it('still throws a refusal that is not retryable', async () => {
    const corrupt = agentSessionRefusalError('agent_session_journal_unreadable', {
      reason: 'journalCorrupt'
    })
    registry.history.mockRejectedValue(corrupt)
    await expect(chatRows('made-up-session')).rejects.toBeInstanceOf(AgentSessionRefusalError)
  })

  it('still throws an error that is no refusal', async () => {
    registry.history.mockRejectedValue(new Error('boom'))
    await expect(chatRows('made-up-session')).rejects.toThrow('boom')
  })
})
