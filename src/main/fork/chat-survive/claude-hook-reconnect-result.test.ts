// BAD-1057: Claude Code's own words for a call whose hook the restart cut (copied from its 2.1.332
// output) read as interrupted in the journal, while another failed tool result stays failed.
import { describe, expect, it } from 'vitest'
import { agentJournalToolCallLifecycle } from '../../../shared/agent-session/journal/agent-journal-tool-call-lifecycle'
import {
  claudeToolBody,
  claudeToolResults,
  type ClaudeMessageEnvelope
} from '../../claude/structured/journal/claude-structured-item-translation'

function resultBody(text: string) {
  const envelope: ClaudeMessageEnvelope = {
    sessionId: 's',
    uuid: 'u',
    role: 'user',
    messageId: null,
    parentToolUseId: null,
    content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: true, content: text }]
  }
  const [result] = claudeToolResults(envelope)
  return claudeToolBody({ tool: { id: 'toolu_1', name: 'Bash', input: {} }, result })
}

describe('a tool call cut before its hook answered', () => {
  it('shows interrupted, not failed', () => {
    const body = resultBody(
      'PreToolUse:Bash hook error: The SDK host reconnected before its PreToolUse hook answered, so this tool call was not executed. No one denied it; retry the same tool call.'
    )
    if (body.kind !== 'tool-call') {
      throw new Error('not a tool call')
    }
    expect(agentJournalToolCallLifecycle(body)).toBe('interrupted')
  })

  it('leaves any other failed result failed', () => {
    const body = resultBody('Exit code 1\nno such file')
    if (body.kind !== 'tool-call') {
      throw new Error('not a tool call')
    }
    expect(agentJournalToolCallLifecycle(body)).toBe('failed')
  })
})
