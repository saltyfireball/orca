// BAD-1730: on a host signed in to no Orca Cloud account, the owner's own paired devices tick the
// owner's steps as the owner (the phone they marked as theirs, and a desktop that claims the same
// account), so the last tick answers the ask; another account's desktop still reads as a teammate.
// Through the real dispatcher, runtime, items store and owner device marks on a real registry; only
// the device account claims (each connection's own report) and the mail's delivery are stubbed.
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { DeviceRegistry } from '../../runtime/rpc/server/pairing/device-registry'
import {
  attachForkOwnerDeviceMarks,
  markForkOwnerDevice,
  resetForkOwnerDeviceMarksForTests
} from '../device-approval/owner-device-marks'
import { botItemChangeMail } from '../../bots/items/bot-items-mail-text'
import { rig, settleTeammateRig, TEAMMATE } from '../../bots/team-share/teammate-tabs.test-support'

let dir = ''
afterEach(async () => {
  resetForkOwnerDeviceMarksForTests()
  await settleTeammateRig()
  rmSync(dir, { recursive: true, force: true })
})

const StepReply = z.object({ completed: z.boolean(), answered: z.boolean() })

async function setup() {
  const r = await rig()
  dir = mkdtempSync(join(tmpdir(), 'fork-owner-step-'))
  const registry = new DeviceRegistry(dir)
  const phone = registry.addDevice('Pocket phone', 'mobile').deviceId
  const desk = registry.addDevice('Owner laptop', 'runtime').deviceId
  const stranger = registry.addDevice('Other laptop', 'runtime').deviceId
  attachForkOwnerDeviceMarks({ getDeviceRegistry: () => registry }, dir)
  const accounts: Record<string, { id: string; name: string }> = {
    [phone]: { id: 'usr_owner', name: 'Pat' },
    [desk]: { id: 'usr_owner', name: 'Pat' },
    [stranger]: { id: 'usr_stranger', name: 'Sam' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup is a writable own field of the runtime.
  ;(r.runtime.parts.host as { pairedDeviceAccount: unknown }).pairedDeviceAccount = (id: string) =>
    accounts[id] ?? null
  expect(r.runtime.parts.bots.getConnectorCloud()).toBeNull()
  vi.spyOn(r.runtime.parts.bots.botItems, 'sendOwedMail').mockResolvedValue(undefined)
  const store = r.runtime.parts.bots.botItems.store()
  const bot = { kind: 'bot', botId: TEAMMATE.botId, chatId: 'chat-home' } as const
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
      ask: { questions: [{ prompt: 'Ready?', options: [{ label: 'Done' }, { label: 'Not yet' }] }] }
    },
    bot
  )
  const view = await store.viewRows([uid])
  const number = view.items.find((row) => row.uid === uid)?.number ?? 0
  const tick = async (deviceId: string, clientKind?: 'mobile') =>
    StepReply.parse(
      await r.call(
        deviceId,
        'bots.items.owner.step',
        {
          botId: TEAMMATE.botId,
          item: String(number),
          set: view.steps?.[uid]?.eventId,
          index: 0,
          state: 'done'
        },
        clientKind
      )
    )
  const mailText = async () =>
    botItemChangeMail(
      (await store.owedMail(0)).mails.find((entry) =>
        entry.changes.some(({ event }) => event.kind === 'steps_done')
      )?.changes ?? [],
      botWorkChoiceTexts(BOT_WORK_CHOICE_DEFAULTS)
    )?.body
  return { phone, desk, stranger, tick, mailText }
}

const markAsMine = (deviceId: string) => markForkOwnerDevice({ kind: 'desktop' }, deviceId, true)

it('answers the ask on the last tick from the phone the owner marked', async () => {
  const s = await setup()
  await markAsMine(s.phone)
  expect(await s.tick(s.phone, 'mobile')).toEqual({ completed: true, answered: true })
})

it('answers the ask on the last tick from a desktop of the marked phone’s account', async () => {
  const s = await setup()
  await markAsMine(s.phone)
  expect(await s.tick(s.desk)).toEqual({ completed: true, answered: true })
})

it('reads another account’s desktop as a teammate, whose tick never answers the ask', async () => {
  const s = await setup()
  await markAsMine(s.phone)
  expect(await s.tick(s.stranger)).toEqual({ completed: true, answered: false })
  expect(await s.mailText()).toContain("Your owner's teammate ticked every step, not your owner")
})

it('marks nobody by itself: with no device marked, an account claim stays a teammate’s', async () => {
  const s = await setup()
  expect(await s.tick(s.desk)).toEqual({ completed: true, answered: false })
})
