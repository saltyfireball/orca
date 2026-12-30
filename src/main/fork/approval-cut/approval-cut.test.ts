// BAD-2241: nobody approves what they could not read. Through each agent's real approval, the journal's own
// schema, the worker card and the prompt Telegram and Lark post, with the answer they send back.
import { describe, expect, it } from 'vitest'
import { AgentJournalItemBodySchema } from '#shared/agent-session/journal/agent-session-journal-schemas'
import type { AgentJournalApprovalItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { readShellApprovalDetail } from '#shared/agent-session/requests/prompts/agent-session-approval-shell-detail'
import { deriveInteractivePrompt } from '#shared/agent-hook-listener/interactive-tool'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import {
  chatApprovalFromJournal,
  parseApprovalFromStatus
} from '#shared/native-chat/input/native-chat-interactive-prompt'
import { KIMI_ACP_DIALECT } from '../../acp/acp-dialects/kimi-dialect'
import { acpPermissionPresentation } from '../../acp/requests/acp-timeline-requests'
import { claudeApprovalItem } from '../../claude/structured/journal/claude-structured-prompt-items'
import { codexApprovalItem } from '../../codex/structured/prompts/codex-structured-prompt-items'
import type { ConversationChat } from '../../external-conversations/external-conversation-chat'
import {
  answerChatPrompt,
  pendingChatPrompt
} from '../../external-conversations/external-conversation-chat-prompts'
import { imessageChoice } from '../../imessage/imessage-prompt'
import { postLarkPromptCard } from '../../lark/lark-prompt-delivery'
import { workerApprovalPayload } from '../../runtime/orchestration/workers/approvals/worker-approval'
import { postTelegramPrompt } from '../../telegram/telegram-prompt-format'
import { zcodeInteractionPresentation } from '../../zcode/structured/prompts/zcode-structured-interactions'

const LIMIT = 128 * 1024
const ENDING = '&& echo the-very-end'
const commandOf = (length: number): string =>
  `echo ${'x'.repeat(length - ENDING.length - 6)} ${ENDING}`

const claude = (input: Record<string, unknown>, toolName = 'Bash') =>
  claudeApprovalItem({
    requestId: 'r1',
    promptKey: 'k1',
    toolUseId: 't1',
    toolName,
    kind: 'approval',
    displayName: toolName,
    input,
    suggestions: [],
    questionIds: [],
    settle: () => {}
  })

const acp = (toolCall: object) => ({
  sessionId: 's-1',
  toolCall: { toolCallId: 'c-1', kind: 'execute', ...toolCall },
  options: [
    { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
    { optionId: 'always', kind: 'allow_always', name: 'Always allow' },
    { optionId: 'reject', kind: 'reject_once', name: 'Reject' }
  ]
})

const intents = (body: object): unknown[] =>
  'options' in body && Array.isArray(body.options) ? body.options.map(({ intent }) => intent) : []
const STANDARD = ['allow_once', 'allow_always', 'reject_once']

describe('the approval Orca shows', () => {
  it('holds a 6,000 character command of Claude to its end, with every answer', () => {
    const command = commandOf(6000)
    const body = claude({ command, description: 'Say it' })
    const card = chatApprovalFromJournal(body)
    expect(readShellApprovalDetail(card.detail!, 'Bash', undefined)?.command).toBe(command)
    expect(card.forkCut).toBeUndefined()
    expect(intents(body)).toEqual(STANDARD)
  })

  it('keeps a short command as it was', () => {
    const body = claude({ description: 'List', command: 'ls -la' })
    expect(body.detail).toBe('{\n  "description": "List",\n  "command": "ls -la"\n}')
    expect(body).not.toHaveProperty('forkCut')
  })

  it.each([
    ['a plain command', commandOf(LIMIT + 5000), {}],
    ['one JSON writes longer', `${'"\n'.repeat(LIMIT / 2)}${ENDING}`, {}],
    ['one with long arguments beside it', commandOf(LIMIT), { why: 'y'.repeat(9000) }]
  ])('counts what it leaves out of %s and offers no lasting answer', (_what, command, others) => {
    const body = claude({ ...others, command })
    expect(Buffer.byteLength(body.detail!)).toBeLessThanOrEqual(LIMIT)
    const shown = JSON.parse(body.detail!)
    const kept = shown.command.replace(/\n\[Orca: output truncated[^\n]*\]$/, '')
    expect(command.startsWith(kept)).toBe(true)
    const rest = shown.otherArguments ? JSON.stringify(others).length - 4000 : 0
    // The cut mark opens with a line break, which can stand for one the command had there.
    const missing = command.length - kept.length + rest
    expect([missing, missing - 1]).toContain(body.forkCut)
    expect(intents(body)).toEqual(['allow_once', 'reject_once'])
    // The journal's reader keeps the count, and the card gets it.
    const read = AgentJournalItemBodySchema.parse(JSON.parse(JSON.stringify(body)))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an approval went in.
    expect(chatApprovalFromJournal(read as AgentJournalApprovalItem).forkCut).toBe(body.forkCut)
  })

  it('counts a file too long to show, too', () => {
    const body = claude({ file_path: '/work/a.txt', content: 'z'.repeat(LIMIT * 2) }, 'Write')
    expect(body.forkCut).toBeGreaterThan(LIMIT - 200)
    expect(intents(body)).toEqual(['allow_once', 'reject_once'])
  })

  it.each([
    ['fits', commandOf(6000)],
    ['is too long', commandOf(LIMIT * 2)]
  ])('does the same for every other agent when its command %s', (_what, command) => {
    const text = `Requesting approval to run command: ${command}`
    const bodies = [
      codexApprovalItem({
        method: 'item/commandExecution/requestApproval',
        params: { command, availableDecisions: ['accept', 'acceptForSession', 'decline'] },
        detail: null
      }),
      codexApprovalItem({
        method: 'item/fileChange/requestApproval',
        params: {
          changes: [{ path: 'a.txt', diff: command }],
          availableDecisions: ['accept', 'acceptForSession', 'decline']
        },
        detail: null
      }),
      acpPermissionPresentation(acp({ rawInput: { command }, name: 'shell' })).body,
      acpPermissionPresentation(
        acp({ content: [{ type: 'diff', path: 'a.txt', oldText: null, newText: command }] })
      ).body,
      KIMI_ACP_DIALECT.request!(
        'session/request_permission',
        acp({ title: 'Shell', content: [{ type: 'content', content: { type: 'text', text } }] })
      )!.body,
      zcodeInteractionPresentation(
        'interaction/requestPermission',
        {
          requestId: 'r',
          toolName: 'Bash',
          input: { command },
          options: STANDARD.map((kind) => ({ optionId: kind, kind, name: kind }))
        },
        's-1'
      )!.body
    ]
    const cut = command.length > LIMIT
    for (const body of bodies) {
      expect(body).toMatchObject({ detail: expect.any(String) })
      expect('forkCut' in body).toBe(cut)
      expect(intents(body)).toEqual(cut ? ['allow_once', 'reject_once'] : STANDARD)
      expect(JSON.stringify(body).includes(ENDING)).toBe(!cut)
    }
  })

  it("says what a worker's card and a terminal agent's card leave out", () => {
    const item: AgentJournalApprovalItem = {
      ...claude({ command: commandOf(6000) }),
      options: [
        { id: 'allow', label: 'Allow', intent: 'allow_once' },
        { id: 'session', label: 'Session', intent: 'allow_always', sessionOnly: true },
        { id: 'deny', label: 'Deny', intent: 'reject_once' }
      ]
    }
    const worker = { handle: 'h', dispatchId: 'd', taskId: 't' }
    const cut = workerApprovalPayload({ approvalId: 'a', item, worker })
    expect(cut).toMatchObject({
      allowedActions: ['allow', 'deny'],
      forkCut: item.detail!.length - 2000
    })
    expect(cut.allowForSession).toBeUndefined()
    const whole = workerApprovalPayload({
      approvalId: 'a',
      item: { ...item, detail: 'ls' },
      worker
    })
    expect(whole.allowForSession).toBe(true)
    expect(whole.forkCut).toBeUndefined()

    const terminal = (command: string) =>
      parseApprovalFromStatus(deriveInteractivePrompt('Bash', { command }, 'PermissionRequest'))!
    expect(terminal(commandOf(6000)).forkCut).toBe(5800)
    expect(terminal('ls')).not.toHaveProperty('forkCut')
  })
})

it('reaches iMessage as a prompt that can only be refused', () => {
  const prompt = {
    kind: 'approval' as const,
    promptId: 'p',
    tool: 'Bash',
    summary: 'cut',
    raisedBy: 'conversation' as const,
    options: [{ id: 'deny', label: 'Deny' }]
  }
  expect(imessageChoice(prompt)?.text).toMatch(/^cut\nReply 1 [A-F0-9]{6} for Deny\.$/)
})

type Button = { id: string; label: string }

/** What `source` posts for the approval, and what an answer from it does. */
async function app(source: 'telegram' | 'lark', body: AgentJournalApprovalItem) {
  const item = { itemId: 'p-1', revision: 1, sequence: 1, observedAt: 1, body }
  const heard: unknown[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what showing and answering a prompt reads.
  const chat = {
    deps: { store: { getConversation: () => ({ currentFence: 1, provider: 'claude' }) } },
    publishedWork: () => ({ actionablePrompts: [item] }),
    currentWork: async () => ({ actionablePrompts: () => [item] }),
    mutations: {
      respondToPrompt: async (_caller: unknown, { optionId }: { optionId?: string }) => {
        heard.push(optionId)
        return { ok: true as const, value: {} }
      }
    }
  } as unknown as ConversationChat
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what showing and answering a prompt reads.
  const link = {
    source,
    externalId: 'x',
    sessionId: 's-1',
    agent: 'claude',
    paneKey: 'chat:s-1',
    bot: { kind: 'bot', botId: 'bot-one' },
    createdAt: 1
  } as unknown as ExternalConversationLink
  const prompt = { ...pendingChatPrompt(chat, link)!, raisedBy: 'conversation' as const }
  let text = ''
  let buttons: string[] = []
  if (source === 'telegram') {
    const client = {
      sendMessage: async (message: {
        text: string
        replyMarkup?: { inline_keyboard: { text: string }[][] }
      }) => {
        text = message.text
        buttons = (message.replyMarkup?.inline_keyboard ?? []).flat().map((key) => key.text)
        return { message_id: 1 }
      }
    }
    const store = { addMessageToThread: async () => {} }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: posting a prompt only sends and notes the message.
    await postTelegramPrompt(client as never, store as never, { chatId: 5 } as never, 'x', prompt)
  } else {
    const send = async ({ content }: { content: { body: { elements: object[] } } }) => {
      text = JSON.stringify(content)
      buttons = content.body.elements.flatMap((part) =>
        'tag' in part && part.tag === 'button' && 'text' in part
          ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a Lark button's text has content.
            [(part.text as { content: string }).content]
          : []
      )
      return { messageId: 'om_1' }
    }
    const client = { sendMessage: send, replyMessage: send }
    const target = { appId: 'cli_1', chatId: 'oc_1', receiveIdType: 'chat_id', isGroup: false }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: posting a prompt only sends.
    await postLarkPromptCard(client as never, target as never, 'x', prompt, new Set())
  }
  const answer = (optionId: string) =>
    answerChatPrompt(chat, link, {
      promptId: 'p-1',
      optionId,
      signal: new AbortController().signal
    })
  const options: Button[] = prompt.kind === 'unsupported' ? [] : prompt.options
  return { text, buttons, options, heard, answer, prompt }
}

describe.each(['telegram', 'lark'] as const)('the approval %s shows', (source) => {
  it('offers only Deny for a command over its limit, says how much is missing, and takes no Allow', async () => {
    const command = commandOf(6000)
    const h = await app(source, claude({ command }))
    expect(h.buttons).toEqual(['Deny'])
    const [, missing] = /(\d+) more characters of this request are not shown here/.exec(h.text)!
    expect(h.text).toContain('open it in Orca')
    expect(h.text).not.toContain(ENDING)
    expect(Number(missing)).toBe(
      command.length - 5 - /x+/.exec(h.text.slice(h.text.indexOf('echo ')))![0].length
    )
    // A button from an older card, or an answer made up elsewhere.
    for (const optionId of ['allow', 'allowForSession']) {
      expect(await h.answer(optionId)).toEqual({ outcome: 'refused', reason: 'option_not_offered' })
    }
    expect(h.heard).toEqual([])
    expect(await h.answer('deny')).toEqual({ outcome: 'accepted' })
    expect(h.heard).toEqual(['deny'])
  })

  it('leaves a short command as it was', async () => {
    const h = await app(source, claude({ command: 'ls -la' }))
    expect(h.buttons).toEqual(['Allow', 'Allow for this session', 'Deny'])
    expect(h.text).not.toContain('not shown')
    expect(await h.answer('allowForSession')).toEqual({ outcome: 'accepted' })
  })

  it('offers Allow when only the description is cut', async () => {
    const body = { ...claude({ command: 'ls -la' }), description: 'It cleans up. '.repeat(200) }
    expect((await app(source, body)).buttons).toContain('Allow')
  })

  it('counts a name too long for the card', async () => {
    const body = { ...claude({ command: 'ls' }), displayName: `Bash ${'n'.repeat(3000)}` }
    expect((await app(source, body)).buttons).toEqual(['Deny'])
  })

  it('sends a request with no plain refusal to Orca', async () => {
    const body = claude({ command: commandOf(6000) })
    const options = body.options.filter(({ id }) => id !== 'deny')
    const h = await app(source, { ...body, options })
    expect(h.prompt.kind).toBe('unsupported')
    expect(h.buttons).toEqual([])
  })
})
