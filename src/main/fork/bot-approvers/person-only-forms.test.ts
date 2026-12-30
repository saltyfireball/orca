// BAD-1921: an MCP server's form (personOnly, BAD-1864) answered from a bot's chat app. Through the
// real ExternalConversationSeam and answerChatPrompt: a local app's answer that does not prove the
// owner is refused and the agent never hears it, the owner's goes, iMessage (owner rows only) goes,
// and plain questions and approvals keep their rules. The cloud is shown the form as one only Orca
// answers, so Slack and Discord carry none of its words and offer no buttons.
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ExternalConversationLink } from '../../../shared/connectors/external-conversation-link'
import type { ConnectorPrompt } from '../../../shared/connectors/connector-cloud-contract'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  chatPaneKey,
  type ConversationChat
} from '../../external-conversations/external-conversation-chat'
import { pendingChatPrompt } from '../../external-conversations/external-conversation-chat-prompts'
import { DeliveryReceipts } from '../../external-conversations/external-conversation-delivery-receipts'
import type { ExternalConversationHost } from '../../external-conversations/external-conversation-host'
import type { ExternalConversationLinkStore } from '../../external-conversations/external-conversation-link-index'
import { ExternalConversationSeam } from '../../external-conversations/external-conversation-seam'
import { quietSeamDeps } from '../../external-conversations/external-conversation-seam-deps.test-fixture'
import { wirePrompt } from '../../connector-cloud/connector-snapshot'

const SESSION_ID = 'form-chat-1'
const FOLDER_ID = 'form-home-1'
const TELEGRAM = { source: 'telegram' as const, externalId: '900001:dm' }
const IMESSAGE = { source: 'imessage' as const, externalId: 'imessage:1' }
const SLACK = { source: 'slack' as const, externalId: 'T0001:C0001:1700000000.000100' }

function question(itemId: string, personOnly: boolean): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence: 2,
    observedAt: 2,
    body: {
      kind: 'question',
      questions: [
        {
          id: 'q',
          question: 'Let the docs server read your workspace list?',
          options: [
            { id: 'accept', label: 'Accept' },
            { id: 'decline', label: 'Decline' }
          ]
        }
      ],
      ...(personOnly ? { personOnly: true as const } : {}),
      resolution: { state: 'pending', answers: null, resolvedBy: null, resolvedAt: null }
    }
  } as unknown as AgentJournalRenderItem
}

const APPROVAL: AgentJournalRenderItem = {
  itemId: 'approval-1',
  revision: 1,
  sequence: 3,
  observedAt: 3,
  body: {
    kind: 'approval',
    toolName: 'Bash',
    displayName: 'Bash',
    title: 'Run command',
    detail: null,
    options: [
      { id: 'allow', label: 'Allow' },
      { id: 'deny', label: 'Deny' }
    ],
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  }
}

let cleanup: (() => void) | null = null
afterEach(() => {
  cleanup?.()
  cleanup = null
})

function rig(prompts: AgentJournalRenderItem[]) {
  const db = new OrchestrationDb(':memory:')
  const linkOf = (thread: { source: 'telegram' | 'imessage' | 'slack'; externalId: string }) =>
    ({
      ...thread,
      sessionId: SESSION_ID,
      agent: 'claude',
      paneKey: chatPaneKey(SESSION_ID),
      bot: { kind: 'bot', botId: 'bot-1' },
      place: thread.source,
      createdAt: 100
    }) as ExternalConversationLink
  const folder = {
    id: FOLDER_ID,
    externalConversations: [linkOf(TELEGRAM), linkOf(IMESSAGE), linkOf(SLACK)]
  }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [folder],
    getFolderWorkspace: (id) => (id === FOLDER_ID ? folder : undefined),
    updateFolderWorkspace: () => {}
  }
  const heard: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat host implements only what the answer path calls.
  const chat = {
    deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
    publishedWork: () => ({ working: false, activeTurnOpener: null, actionablePrompts: prompts }),
    currentWork: async () => ({ actionablePrompts: () => prompts }),
    mutations: {
      respondToPrompt: async (_caller: unknown, input: { itemId: string }) => {
        heard.push(input.itemId)
        return { ok: true as const, value: {} }
      }
    },
    subscribeTurnCompletions: () => () => {},
    journalReads: async () => ({ item: async () => null })
  } as unknown as ConversationChat
  const host: ExternalConversationHost = {
    chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
    bots: {
      refusal: () => null,
      open: async () => ({
        worktreeId: folderWorkspaceKey(FOLDER_ID),
        sessionId: SESSION_ID,
        agent: 'claude'
      }),
      workLinks: async () => []
    }
  }
  const seam = new ExternalConversationSeam(
    quietSeamDeps({
      store,
      receipts: new DeliveryReceipts(() => db),
      onWorkspaceRemoved: () => () => {},
      readHookRow: () => null,
      onAgentPaneChange: () => () => {},
      promptsAudience: () => true
    })
  )
  cleanup = () => {
    seam.dispose('connectors_disabled')
    db.close()
  }
  return { seam, host, heard, chat, linkOf }
}

describe("an MCP server's form answered from a chat app (BAD-1921)", () => {
  it('refuses a local app answer that does not prove the owner, and takes the owner one', async () => {
    const { seam, host, heard } = rig([question('form-1', true)])
    expect(await seam.answer(host, TELEGRAM, 'form-1', '1')).toEqual({
      outcome: 'refused',
      reason: 'prompt_unsupported'
    })
    expect(
      await seam.answer(host, TELEGRAM, 'form-1', { optionId: '1', byOwner: false })
    ).toMatchObject({ outcome: 'refused', reason: 'prompt_unsupported' })
    expect(heard).toEqual([])
    expect(await seam.answer(host, TELEGRAM, 'form-1', { optionId: '1', byOwner: true })).toEqual({
      outcome: 'accepted'
    })
    expect(heard).toEqual(['form-1'])
  })

  it('refuses a cloud answer, which names no sender, and takes an iMessage one', async () => {
    const { seam, host, heard } = rig([question('form-2', true)])
    expect(await seam.answer(host, SLACK, 'form-2', '1')).toMatchObject({ outcome: 'refused' })
    expect(await seam.answer(host, SLACK, 'form-2', { text: 'yes' })).toMatchObject({
      outcome: 'refused'
    })
    expect(heard).toEqual([])
    expect(await seam.answer(host, IMESSAGE, 'form-2', '1')).toEqual({ outcome: 'accepted' })
    expect(heard).toEqual(['form-2'])
  })

  it('keeps the rules of a plain question and an approval', async () => {
    const plain = rig([question('ask-1', false)])
    expect(await plain.seam.answer(plain.host, TELEGRAM, 'ask-1', '1')).toEqual({
      outcome: 'accepted'
    })
    expect(await plain.seam.answer(plain.host, SLACK, 'ask-1', '2')).toEqual({
      outcome: 'accepted'
    })
    cleanup?.()
    const approval = rig([APPROVAL])
    expect(await approval.seam.answer(approval.host, SLACK, 'approval-1', 'allow')).toEqual({
      outcome: 'accepted'
    })
    expect(approval.heard).toEqual(['approval-1'])
  })

  it('marks the form for the local apps and shows the cloud one only Orca answers', () => {
    const { chat, linkOf } = rig([question('form-3', true)])
    const local = pendingChatPrompt(chat, linkOf(TELEGRAM))
    expect(local).toMatchObject({ kind: 'question', personOnly: true })
    const wired = wirePrompt({ ...(local as ConnectorPrompt), raisedBy: 'conversation' })
    expect(wired).toEqual({ kind: 'unsupported', promptId: 'form-3', raisedBy: 'conversation' })
    expect(JSON.stringify(wired)).not.toContain('workspace list')
    const plain = pendingChatPrompt(
      {
        ...chat,
        publishedWork: () => ({ actionablePrompts: [question('ask-2', false)] })
      } as never,
      linkOf(TELEGRAM)
    )
    expect(plain).not.toHaveProperty('personOnly')
    expect(wirePrompt(plain as ConnectorPrompt)).toMatchObject({ kind: 'question' })
  })

  it('never invites a typed answer to a form with free text, and keeps its words from the cloud', () => {
    const typed = (personOnly: boolean) => {
      const item = question('form-4', personOnly)
      Object.assign((item.body as { questions: object[] }).questions[0]!, {
        multiSelect: true,
        freeTextQuestionId: 'q'
      })
      return item
    }
    const form = rig([typed(true)])
    const local = pendingChatPrompt(form.chat, form.linkOf(TELEGRAM))
    expect(local).toMatchObject({ kind: 'unsupported', text: expect.stringContaining('workspace') })
    expect(local).not.toHaveProperty('byReply')
    expect(pendingChatPrompt(form.chat, form.linkOf(SLACK))).toEqual({
      kind: 'unsupported',
      promptId: 'form-4'
    })
    cleanup?.()
    const plain = rig([typed(false)])
    expect(pendingChatPrompt(plain.chat, plain.linkOf(TELEGRAM))).toMatchObject({ byReply: true })
  })
})
