// BAD-2322: a card never offers "Allow for this session" without saying what it lets through. Claude's
// suggestions go through the real approval, the journal's schema, the card model and the prompt a chat
// app posts, with the answer it sends back.
import { describe, expect, it } from 'vitest'
import type { PermissionUpdate } from '@anthropic-ai/claude-agent-sdk'
import { AgentJournalItemBodySchema } from '#shared/agent-session/journal/agent-session-journal-schemas'
import type { AgentJournalApprovalItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { approvalShownFields } from '#shared/fork/approval-visible-text'
import { chatApprovalFromJournal } from '#shared/native-chat/input/native-chat-interactive-prompt'
import { ClaudeJournalPrompts } from '../../claude/structured/journal/claude-structured-journal-prompts'
import { codexApprovalItem } from '../../codex/structured/prompts/codex-structured-prompt-items'
import type { ConversationChat } from '../../external-conversations/external-conversation-chat'
import {
  answerChatPrompt,
  pendingChatPrompt
} from '../../external-conversations/external-conversation-chat-prompts'
import { forkSessionSuggestions } from '../claude-session-allow/claude-session-suggestions'

const rule = (toolName: string, ruleContent?: string): PermissionUpdate => ({
  type: 'addRules',
  rules: [{ toolName, ...(ruleContent ? { ruleContent } : {}) }],
  behavior: 'allow',
  destination: 'localSettings'
})
const EDITS: PermissionUpdate = { type: 'setMode', mode: 'acceptEdits', destination: 'session' }

/** The approval Claude's request puts in the journal, as a reader of any device parses it. */
function journaled(
  suggestions: PermissionUpdate[],
  { mode = 'ask', command = 'npm test -- a' }: { mode?: string; command?: string } = {}
): AgentJournalApprovalItem {
  const bodies: unknown[] = []
  const append = (_id: unknown, body: unknown) => bodies.push(body)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the two calls a prompt makes.
  const sink = { appendItem: append, publish: () => {} } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the mode is read.
  const session = { reportedOptions: { reportedPermissionMode: mode } } as never
  const prompts = new ClaudeJournalPrompts({
    sink,
    turnScope: () => ({ kind: 'thread' }),
    forkSentSuggestions: (sent) => forkSessionSuggestions(sent, session)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields an approval reads.
  const event = {
    type: 'prompt',
    sessionId: 's',
    prompt: {
      requestId: 'r',
      promptKey: 'k',
      toolUseId: 't',
      toolName: 'Bash',
      displayName: 'Bash',
      kind: 'approval',
      input: { command },
      suggestions,
      questionIds: [],
      settle: () => {}
    }
  } as never
  prompts.handle(event)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an approval went in.
  return AgentJournalItemBodySchema.parse(
    JSON.parse(JSON.stringify(bodies[0]))
  ) as AgentJournalApprovalItem
}

const allows = (suggestions: PermissionUpdate[], options?: { mode?: string; command?: string }) =>
  chatApprovalFromJournal(journaled(suggestions, options)).forkSessionAllows

function posted(body: AgentJournalApprovalItem, source: string) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what showing and answering a prompt reads.
  const link = { sessionId: 's', source } as unknown as ExternalConversationLink
  const item = { itemId: 'i', revision: 1, body }
  const sent: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what showing and answering a prompt reads.
  const chat = {
    publishedWork: () => ({ actionablePrompts: [item] }),
    currentWork: async () => ({ actionablePrompts: () => [item] }),
    deps: { store: { getConversation: () => ({ currentFence: 1, provider: 'claude' }) } },
    mutations: {
      respondToPrompt: async (_caller: unknown, { optionId }: { optionId: string }) => {
        sent.push(optionId)
        return { ok: true }
      }
    }
  } as unknown as ConversationChat
  const prompt = pendingChatPrompt(chat, link)
  if (prompt?.kind !== 'approval') {
    throw new Error('expected an approval')
  }
  return {
    summary: prompt.summary ?? '',
    options: prompt.options.map(({ id }) => id),
    press: (optionId: string) =>
      answerChatPrompt(chat, link, {
        promptId: 'i',
        optionId,
        signal: new AbortController().signal
      })
  }
}

describe('what Allow for this session allows (BAD-2322)', () => {
  it('says each rule of Claude in words, all of them', () => {
    expect(
      allows([
        rule('Bash', 'npm test:*'),
        rule('Bash', 'git * main'),
        rule('Bash', 'npm test -- a'),
        rule('Bash'),
        rule('Read', '//srv/data/**'),
        rule('WebFetch', 'domain:example.com'),
        rule('mcp__notes__add'),
        { type: 'addDirectories', directories: ['/srv/a', '/srv/b'], destination: 'session' },
        EDITS
      ])
    ).toEqual([
      'Bash commands starting with: npm test',
      'Bash commands matching: git * main',
      'This exact command',
      'Every Bash command',
      'Read in the folder: /srv/data',
      'Fetch pages from: example.com',
      'Every use of mcp__notes__add',
      'Work in the folder: /srv/a',
      'Work in the folder: /srv/b',
      'Every file edit in this chat (Accept edits)'
    ])
  })

  it('names no change of mode the answer will not make, and says when nothing is kept', () => {
    expect(allows([EDITS], { mode: 'auto' })).toEqual([])
    expect(allows([])).toEqual([])
  })

  it('offers no lasting answer for a rule too long to show', () => {
    const body = journaled([rule('Bash', `${'x'.repeat(3000)}:*`)])
    expect(body.options.map(({ id }) => id)).toEqual(['allow', 'deny'])
    expect(body.forkSessionAllows).toBeUndefined()
  })

  it('marks hidden characters in a rule', () => {
    const { approval, marked } = approvalShownFields(
      chatApprovalFromJournal(journaled([rule('Bash', 'npm\u202e test:*')]))
    )
    expect(marked).toBe(1)
    expect(approval.forkSessionAllows).toEqual(['Bash commands starting with: npm[U+202E] test'])
  })

  it('keeps the words of another agent', () => {
    expect(
      codexApprovalItem({
        method: 'item/commandExecution/requestApproval',
        params: { command: 'ls', availableDecisions: ['accept', 'acceptForSession', 'decline'] },
        detail: null
      })
    ).not.toHaveProperty('forkSessionAllows')
  })

  it.each(['telegram', 'lark', 'slack'])(
    'posts the rules to %s with the answer',
    async (source) => {
      const { summary, options, press } = posted(journaled([rule('Bash', 'npm test:*')]), source)
      expect(summary).toContain('If allowed for this session:')
      expect(summary).toContain('- Bash commands starting with: npm test')
      expect(options).toEqual(['allow', 'allowForSession', 'deny'])
      expect(await press('allowForSession')).toMatchObject({ outcome: 'accepted' })
    }
  )

  it('takes no lasting answer from a chat app that had no room for the rules', async () => {
    const many = Array.from({ length: 30 }, (_, i) => rule('Bash', `${'y'.repeat(100)}${i}:*`))
    const { summary, options, press } = posted(journaled(many), 'telegram')
    expect(Buffer.byteLength(summary)).toBeLessThanOrEqual(1500)
    expect(summary).toContain('would keep 30 rules')
    expect(options).toEqual(['allow', 'deny'])
    expect(await press('allowForSession')).toMatchObject({ reason: 'option_not_offered' })
    expect(await press('allow')).toMatchObject({ outcome: 'accepted' })
  })
})
