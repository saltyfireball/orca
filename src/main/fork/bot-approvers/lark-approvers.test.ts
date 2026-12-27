// BAD-1868: through LarkRouter.handleCardAction, a member's tap on an approval card is refused with a
// short reason and the card stays open while only the owner approves; the owner approves; with
// everyone chosen the member approves; a member still answers a question and stops a turn.
import { afterEach, describe, expect, it } from 'vitest'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import type { LarkAppCredential } from '../../lark/lark-credential-store'
import { larkConversationExternalId, LarkRouter } from '../../lark/lark-router'
import type { LarkPendingPrompt } from '../../lark/lark-router-types'
import { LarkStateStore } from '../../lark/lark-state-store'
import type { ForkBotApprovers } from '../../../shared/fork/bot-approvers'

const APP = 'cli_a1b2c3d4e5f60001'
const OWNER = 'ou_owner_ada'
const MEMBER = 'ou_member_sam'
const app: LarkAppCredential = {
  appId: APP,
  appSecret: 'sec_test',
  region: 'feishu',
  botId: 'bot-scout',
  ownerOpenId: OWNER,
  botOpenId: 'ou_bot_scout',
  botName: 'Scout',
  updatedAt: '2026-01-01T00:00:00.000Z'
}
const stores: LarkStateStore[] = []

afterEach(() => {
  for (const store of stores.splice(0)) {
    store.close()
  }
})

function setup(forkApprovers?: ForkBotApprovers) {
  const stateStore = new LarkStateStore(':memory:')
  stores.push(stateStore)
  const bot = makeTestBot({
    id: 'bot-scout',
    name: 'Scout',
    members: [{ id: MEMBER, name: 'Sam', source: 'lark', workspaceId: APP }],
    ...(forkApprovers ? { forkApprovers } : {})
  })
  const answered: { promptId: string; optionId: string; by: string }[] = []
  const stops: string[] = []
  const router = new LarkRouter({
    stateStore,
    getApp: (id) => (id === APP ? app : null),
    getBot: (id) => (id === bot.id ? bot : null),
    onAuthorizedMessage: async () => {},
    sendNotice: async () => {},
    sendNote: async () => {},
    onPromptAnswer: async (prompt, optionId, by) => {
      answered.push({ promptId: prompt.promptId, optionId, by })
      return true
    },
    onStopRequested: async (_appId, externalId) => {
      stops.push(externalId)
      return true
    }
  })
  // Each card in a chat of its own: a new prompt closes the chat's older card.
  const card = async (
    kind: LarkPendingPrompt['kind'],
    id: string,
    personOnly?: true
  ): Promise<void> => {
    const externalId = larkConversationExternalId(APP, `oc_${id}`)
    await router.promptCards.handle(
      {
        kind: 'prompt',
        conversation: { source: 'lark', externalId },
        worktreeId: 'ws-scout',
        paneKey: 'pane-1',
        prompt:
          kind === 'approval'
            ? {
                kind: 'approval',
                promptId: id,
                tool: 'bash',
                raisedBy: 'conversation',
                options: [{ id: 'allow', label: 'Approve' }]
              }
            : {
                kind: 'question',
                promptId: id,
                question: 'Which one?',
                ...(personOnly ? { personOnly } : {}),
                options: [{ id: 'allow', label: 'This one' }]
              }
      },
      {
        post: async () => ({
          appId: APP,
          externalId,
          promptId: id,
          kind,
          ...(personOnly ? { personOnly } : {}),
          title: kind === 'approval' ? 'Approve bash' : 'Question',
          openMessageId: `om_${id}`,
          options: [{ id: 'allow', label: 'Approve' }]
        }),
        retire: async () => {}
      }
    )
  }
  const tap = (who: string, id: string) =>
    router.handleCardAction({
      appId: APP,
      operatorOpenId: who,
      openMessageId: `om_${id}`,
      openChatId: 'oc_1',
      actionValue: { action: 'answer', optionId: 'allow' }
    })
  return { router, answered, stops, card, tap }
}

describe('Feishu or Lark approvals (BAD-1868)', () => {
  it('only the owner approves by default; the card stays open for them', async () => {
    const { router, answered, card, tap } = setup()
    await card('approval', 'p1')
    expect(await tap(MEMBER, 'p1')).toEqual({
      toast: {
        type: 'warning',
        content: "Only the owner approves Scout's tool requests. It stays open for them."
      }
    })
    expect(answered).toEqual([])
    expect(router.promptCards.find(`${APP}:om_p1`)).toBeDefined()
    expect(await tap(OWNER, 'p1')).toEqual({
      toast: { type: 'success', content: 'Response sent.' }
    })
    expect(answered).toEqual([{ promptId: 'p1', optionId: 'allow', by: OWNER }])
  })

  it('with everyone chosen a member approves, as upstream allows', async () => {
    const { answered, card, tap } = setup('askers')
    await card('approval', 'p2')
    expect(await tap(MEMBER, 'p2')).toEqual({
      toast: { type: 'success', content: 'Response sent.' }
    })
    expect(answered).toEqual([{ promptId: 'p2', optionId: 'allow', by: MEMBER }])
  })

  it('a member still answers a question and stops a turn', async () => {
    const { router, answered, stops, card, tap } = setup()
    await card('question', 'q1')
    expect(await tap(MEMBER, 'q1')).toEqual({
      toast: { type: 'success', content: 'Response sent.' }
    })
    expect(answered).toEqual([{ promptId: 'q1', optionId: 'allow', by: MEMBER }])
    const externalId = larkConversationExternalId(APP, 'oc_1')
    expect(
      await router.handleCardAction({
        appId: APP,
        operatorOpenId: MEMBER,
        openMessageId: 'om_status',
        openChatId: 'oc_1',
        actionValue: { action: 'stop', externalId }
      })
    ).toEqual({ toast: { type: 'info', content: 'Stopping…' } })
    expect(stops).toEqual([externalId])
  })
})

describe("an MCP server's form in Feishu or Lark (BAD-1921)", () => {
  it("refuses a member's tap with a reason, even with everyone approving, and takes the owner's", async () => {
    for (const approvers of [undefined, 'askers'] as const) {
      const { router, answered, card, tap } = setup(approvers)
      await card('question', 'f1', true)
      expect(await tap(MEMBER, 'f1')).toEqual({
        toast: {
          type: 'warning',
          content: 'Only the owner answers this form for Scout. It stays open for them.'
        }
      })
      expect(answered).toEqual([])
      expect(router.promptCards.find(`${APP}:om_f1`)).toBeDefined()
      expect(await tap(OWNER, 'f1')).toEqual({
        toast: { type: 'success', content: 'Response sent.' }
      })
      expect(answered).toEqual([{ promptId: 'f1', optionId: 'allow', by: OWNER }])
    }
  })
})
