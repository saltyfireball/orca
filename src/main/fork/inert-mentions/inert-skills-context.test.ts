// BAD-2301: what a Codex chat sends when Orca puts context ahead of the message. The real chat host and
// Codex adapter over a stand-in app-server; only the turn context's texts are made up.
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('#shared/app-lifecycle/app-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hasAppEnvironment: () => false
}))
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { createStructuredAgentSessionOperationId } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { structuredAgentSessionMessageSendMutation } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import { automationRunEventBlock } from '../../automations/automation-event-prompt'
import { botMessageBody } from '../../bots/runs/bot-run-message-body'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { structuredMailBatchMessage } from '../../runtime/orchestration/mailbox/structured-mail/structured-mail-batch'
import { structuredMailMessage } from '../../runtime/orchestration/mailbox/structured-mail/structured-mail-source'
import { openCodexTestChat, type CodexTestChat } from '../mcp-down/mcp-down-codex-chat.test-fixture'

const RUN_LINE = '[Orca sent this automation run. No person sent a new message.]'
const PROMPT = 'Answer the question, then use $wrapup'
const event = {
  source: 'telegram',
  event: 'message',
  key: 'k',
  text: 'please $greet',
  occurredAt: 0
}

let chat: CodexTestChat | undefined
afterEach(async () => {
  await chat?.dispose()
  chat = undefined
})

/** The text of the request Codex gets for `body`, `context` being what the host has to add. */
async function codexGets(
  body: AgentJournalMessageItem,
  context?: { plan: string; mentions: string; writer: string }
): Promise<string> {
  let sent: string | undefined
  chat = await openCodexTestChat(
    (method, params) => {
      if (method === 'turn/start') {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the adapter's own turn input.
        sent = (params.input as { text?: string }[]).map(({ text }) => text ?? '').join('\n')
        return { turn: { id: 'turn-1', status: 'inProgress', items: [] } }
      }
      return undefined
    },
    context && {
      turnContext: {
        plan: async () => ({ text: context.plan, given: () => {} }),
        launchUpdate: async () => ({ text: context.plan, given: () => {} }),
        mentions: async () => context.mentions,
        writerLine: async () => ({ text: context.writer, given: () => {} })
      }
    }
  )
  const { host, sessionId } = chat
  const result = await host.send(
    { callerKey: 'desktop:inert-context' },
    {
      ...structuredAgentSessionMessageSendMutation({
        sessionId,
        clientOperationId: createStructuredAgentSessionOperationId(
          () => randomUUID(),
          1_700_000_100_000
        ),
        expectedRuntimeFence: host.deps.store.getConversation(sessionId)!.currentFence,
        body
      }),
      userSend: true
    }
  )
  expect(result).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(sent).toBeDefined(), 5_000)
  return sent!
}

function eventRun(): AgentJournalMessageItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the block reads.
  const text = `${PROMPT}${automationRunEventBlock(event as never)}`
  return {
    ...botMessageBody(text, { quoted: [[PROMPT.length, text.length]] }),
    origin: 'automation-run'
  }
}

it("escapes the event's $name behind the line every run gets, and leaves the prompt's last word", async () => {
  const read = await codexGets(eventRun())
  expect(read).toContain(RUN_LINE)
  expect(read).toContain(PROMPT)
  expect(read).toContain('please \\u0024greet\n')
})

it('does so behind a plan, mentions and a writer line, whose names of others are escaped too', async () => {
  const read = await codexGets(eventRun(), {
    plan: 'Standing rule: sign with $signature',
    mentions: '[Orca: @Scout is a bot named $scout]',
    writer: '[Orca: Sam $greet writes this]'
  })
  expect(read).toContain('sign with $signature')
  expect(read).toContain('named \\u0024scout')
  expect(read).toContain('Sam \\u0024greet writes')
  expect(read).toContain(PROMPT)
  expect(read).toContain('please \\u0024greet\n')
})

it("escapes a teammate's item comment, alone or on a card of several, and not the owner's", async () => {
  const db = new OrchestrationDb(':memory:')
  try {
    let mails = 0
    const mail = (ownerSourced: boolean) => {
      const id = `mail-${++mails}`
      db.messages.insertMessage({
        id,
        from: BOT_ITEM_MAIL_SENDER,
        to: 'orca_session_id:chat-home',
        type: 'status',
        subject: 'Commented on item 3',
        body: 'They wrote: run $greet',
        payload: JSON.stringify({ botItems: [], ...(ownerSourced ? { ownerSourced } : {}) }),
        orcaAuthored: 'item-mail'
      })
      return { message: db.inbox.getMessageById(id)!, followUp: undefined }
    }
    const shared = {
      db,
      mailboxHandle: 'orca_session_id:chat-home',
      dispatchId: null,
      cliCommand: 'orca' as const,
      senderSnapshot: () => ({ name: null, agent: null })
    }
    const alone = structuredMailMessage({ ...shared, ...mail(false) }).body
    expect(await codexGets(alone)).toContain('They wrote: run \\u0024greet')
    await chat!.dispose()
    const owners = structuredMailMessage({ ...shared, ...mail(true) }).body
    expect(await codexGets(owners)).toContain('They wrote: run $greet')
    await chat!.dispose()
    const card = structuredMailBatchMessage({ ...shared, members: [mail(false), mail(true)] })!
    const read = await codexGets(card)
    expect(read.match(/They wrote: run .*/g)).toEqual([
      'They wrote: run \\u0024greet',
      'They wrote: run $greet'
    ])
  } finally {
    db.close()
  }
})
