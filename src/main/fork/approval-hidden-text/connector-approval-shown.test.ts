// BAD-1856: through pendingChatPrompt, the prompt Slack, Telegram and Feishu or Lark receive marks
// hidden characters, warns, says how much a cut left out and stays within the prompt limit.
import { describe, expect, it } from 'vitest'
import type { ConnectorSource } from '../../../shared/connectors/external-conversation-link'
import { CONNECTOR_PROMPT_LIMITS } from '../../../shared/connector-prompt-contract'
import { claudeApprovalItem } from '../../claude/structured/journal/claude-structured-prompt-items'
import type { ConversationChat } from '../../external-conversations/external-conversation-chat'
import { pendingChatPrompt } from '../../external-conversations/external-conversation-chat-prompts'

function prompt(source: ConnectorSource, command: string, description?: string) {
  const body = claudeApprovalItem({
    requestId: 'req-1',
    promptKey: 'bash-1',
    toolUseId: 'tu-1',
    toolName: 'Bash',
    kind: 'approval',
    displayName: 'Bash',
    description,
    input: { command, ...(description ? { description } : {}) },
    suggestions: [],
    questionIds: [],
    settle: () => undefined
  })
  const before = JSON.stringify(body)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal stub supplying publishedWork.
  const chat = {
    publishedWork: () => ({
      actionablePrompts: [{ itemId: 'item_1', revision: 1, observedAt: 1, body }]
    })
  } as unknown as ConversationChat
  const result = pendingChatPrompt(chat, {
    source,
    externalId: 'ext:1',
    sessionId: 'sess-1',
    agent: 'claude',
    paneKey: 'pane:1',
    bot: { kind: 'bot-chat', botId: 'bot-one' },
    createdAt: 1_700_000_000_000
  })
  // The command that runs is the journal's; the prompt text is a marked copy.
  expect(JSON.stringify(body)).toBe(before)
  if (result?.kind !== 'approval') {
    throw new Error('expected an approval prompt')
  }
  return result.summary ?? ''
}

describe('connector approval prompt', () => {
  it('marks a direction override and a zero-width character and warns, on each app', () => {
    for (const source of ['slack', 'telegram', 'lark'] as const) {
      const summary = prompt(source, 'cat a\u202Etxt.sh\u200B')
      expect(summary).toMatch(/^Warning: this request holds 2 hidden/)
      expect(summary).toContain('cat a[U+202E]txt.sh[U+200B]')
      expect(summary).not.toMatch(/[\u202E\u200B]/)
    }
  })

  it('shows an escape sequence as text', () => {
    expect(prompt('telegram', 'echo \u001b[8msecret\u001b[0m')).toContain(
      'echo [U+001B][8msecret[U+001B][0m'
    )
  })

  it('says how much a cut command leaves out and stays within the limit', () => {
    const command = `echo ${'x'.repeat(CONNECTOR_PROMPT_LIMITS.maxTextBytes)}`
    const summary = prompt('slack', command)
    expect(Buffer.byteLength(summary, 'utf-8')).toBeLessThanOrEqual(
      CONNECTOR_PROMPT_LIMITS.maxTextBytes
    )
    expect(summary).toMatch(/\(\d+ more characters not shown\. Open the chat in Orca/)
  })

  it('leaves a plain command as upstream wrote it', () => {
    expect(prompt('telegram', 'ls -la', 'List files')).toBe('List files\n\nls -la')
  })
})
