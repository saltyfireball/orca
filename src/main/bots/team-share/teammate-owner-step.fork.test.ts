// BAD-1680: a workspace teammate on a shared agent may tick the owner's steps, as they may comment and
// answer, but the tick is theirs: the step records them, and their last tick does not answer the ask
// as the owner's done or tell the agent that its owner ticked every step. Through the real
// dispatcher, runtime, items store and teammate admission; only the mail's delivery is held.
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { teammateMethodClass } from './teammate-rules'
import { botItemChangeMail } from '../items/bot-items-mail-text'
import { rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'

afterEach(settleTeammateRig)

const StepReply = z.object({
  eventId: z.string().nullable(),
  completed: z.boolean(),
  answered: z.boolean()
})

async function itemWithSteps(r: Awaited<ReturnType<typeof rig>>) {
  const store = r.runtime.parts.bots.botItems.store()
  // The mail stays owed, for the test to read: nothing is delivered to a chat that is not running.
  vi.spyOn(r.runtime.parts.bots.botItems, 'sendOwedMail').mockResolvedValue(undefined)
  const bot = {
    kind: 'bot',
    botId: TEAMMATE.botId,
    chatId: 'chat-home'
  } as const
  const { uid } = await store.add(
    {
      ownerBotId: TEAMMATE.botId,
      chatId: 'chat-home',
      source: { kind: 'home', title: 'Home Chat' },
      title: 'Set up the printer',
      status: 'planned',
      links: []
    },
    bot
  )
  await store.set(
    uid,
    {
      status: 'needs_you',
      steps: [{ title: 'Plug it in' }],
      ask: {
        questions: [
          {
            prompt: 'Ready?',
            options: [{ label: 'Done' }, { label: 'Not yet' }]
          }
        ]
      },
      comment: 'Please do this.'
    },
    bot
  )
  const view = await store.viewRows([uid])
  const steps = view.steps?.[uid]
  if (!steps) {
    throw new Error('the item has no steps')
  }
  const item = view.items.find((row) => row.uid === uid)
  return { store, uid, number: item?.number ?? 0, set: steps.eventId }
}

it('pins bots.items.owner.step to its siblings’ teammate class', () => {
  for (const sibling of ['bots.items.owner.comment', 'bots.items.owner.mark']) {
    expect(teammateMethodClass('bots.items.owner.step')).toBe(teammateMethodClass(sibling))
  }
  expect(teammateMethodClass('bots.items.owner.step')).toBe('scoped')
})

it('records a teammate’s last tick as theirs, without answering the ask as the owner’s done', async () => {
  const r = await rig()
  const { store, uid, number, set } = await itemWithSteps(r)

  const reply = StepReply.parse(
    await r.call('mate-desk', 'bots.items.owner.step', {
      botId: TEAMMATE.botId,
      item: String(number),
      set,
      index: 0,
      state: 'done'
    })
  )
  expect(reply).toMatchObject({ completed: true, answered: false })

  const row = (await store.viewRows([uid])).items.find((entry) => entry.uid === uid)
  expect(row?.status).toBe('needs_you')
  const mail = (await store.owedMail(0)).mails.find((entry) =>
    entry.changes.some(({ event }) => event.kind === 'steps_done')
  )
  const tick = mail?.changes.find(({ event }) => event.kind === 'steps_done')?.event
  expect(tick?.actor).toMatchObject({
    kind: 'owner',
    person: { accountId: TEAMMATE.accountId }
  })
  const text = botItemChangeMail(mail?.changes ?? [], botWorkChoiceTexts(BOT_WORK_CHOICE_DEFAULTS))
  // Since v1.4.304 upstream names the acting person at the head of the mail.
  expect(text?.body).toContain('Mate changed item 1')
  expect(text?.body).toContain("Your owner's teammate ticked every step, not your owner")
  expect(text?.body).not.toContain('Your owner ticked every step')
  expect(text?.body).toContain('Your owner has not answered')
})

it('still answers the ask as done on the owner’s own last tick', async () => {
  const r = await rig()
  const { store, uid, number, set } = await itemWithSteps(r)

  const reply = StepReply.parse(
    await r.call('owner-desk', 'bots.items.owner.step', {
      botId: TEAMMATE.botId,
      item: String(number),
      set,
      index: 0,
      state: 'done'
    })
  )
  expect(reply).toMatchObject({ completed: true, answered: true })
  expect((await store.viewRows([uid])).items.find((entry) => entry.uid === uid)?.status).toBe(
    'working'
  )
})
