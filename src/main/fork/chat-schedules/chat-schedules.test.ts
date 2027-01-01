// BAD-2314: a schedule Claude keeps in its own process must not end without a word. The real host,
// idle sweep, update check and restart guard over a scripted Claude CLI.
import { afterEach, expect, it, vi } from 'vitest'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { createClaudeOpenTurnChat } from '../plan-mode/claude-open-turn-chat.test-fixture'
import { listBusyChatsFor } from '../restart-guard/busy-chats'
import { askBeforeRestart } from '../restart-guard/restart-guard-dialog'
import { RestartGuard } from '../restart-guard/restart-guard-machine'
import { resetForkScheduleUpdateWaitForTests } from './schedule-holds'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

type Chat = Awaited<ReturnType<typeof createClaudeOpenTurnChat>>
let chat: Chat | undefined
let clock = 0
afterEach(async () => {
  await chat?.rig.dispose()
  chat = undefined
  resetForkScheduleUpdateWaitForTests()
})

/** A chat at rest after one turn, in which Claude ran `tools`. */
async function restedChat(tools: { name: string; input: object; result: object }[]): Promise<Chat> {
  clock = NOW
  const current = await createClaudeOpenTurnChat('acceptEdits', { now: () => clock })
  chat = current
  const { host } = current.rig
  const sent = current.rig.send('set it up')
  expect(await sent.result).toMatchObject({ ok: true })
  await eventually(async () =>
    expect((await current.rig.submission(sent.id))?.dispatchState).toBe('accepted')
  )
  tools.forEach(({ name, input, result }, index) => {
    const id = `toolu_${index}`
    current.emit({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
      uuid: `call-${id}`
    })
    current.emit({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: id, content: 'Scheduled.' }]
      },
      tool_use_result: result,
      uuid: `result-${id}`
    })
  })
  current.finish()
  await eventually(async () => {
    await host.flushStreamedEvents(SESSION)
    expect((await host.currentWork(SESSION))?.working()).toBe(false)
    expect(host.readStatusSummary(SESSION)?.status).toBe('idle')
  })
  return current
}

const hourlyCron = {
  name: 'CronCreate',
  input: { cron: '0 * * * *', prompt: 'check the queue', recurring: true },
  result: { id: 'job1', humanSchedule: 'Every hour', recurring: true }
}
const wakeupIn30 = () => ({
  name: 'ScheduleWakeup',
  input: { delaySeconds: 1800, prompt: 'look again' },
  result: { scheduledFor: NOW + 30 * MINUTE }
})

const agentRuns = (current: Chat) => current.rig.host.reads.agentRunning(SESSION)

const sweepAt = async (current: Chat, at: number) => {
  clock = at
  await current.rig.host.collaboratorsForTests().lifetime.idleSweep.tick()
}

async function statusLines(current: Chat): Promise<string[]> {
  const page = await current.rig.host.history({ sessionId: SESSION, direction: 'tail' })
  return page.ok
    ? page.page.items.flatMap(({ body }) =>
        body.kind === 'status' && 'text' in body ? [body.text] : []
      )
    : []
}

const busy = (current: Chat, kind: 'quit' | 'update') => {
  const { host } = current.rig
  return listBusyChatsFor(
    kind,
    [host.readStatusSummary(SESSION)],
    () => false,
    () => false,
    host.reads.pendingSchedules
  )
}

it('puts a chat with no schedule to sleep as before, with no line', async () => {
  const current = await restedChat([])
  await sweepAt(current, clock + 2 * HOUR)
  expect(agentRuns(current)).toBe(false)
  expect((await statusLines(current)).join()).not.toContain('scheduled')
  expect(busy(current, 'quit')).toEqual([])
})

it('keeps a chat with a repeating schedule awake for a day, then says it ended', async () => {
  const current = await restedChat([hourlyCron])
  const rested = clock
  await sweepAt(current, rested + 23 * HOUR)
  expect(agentRuns(current)).toBe(true)
  await sweepAt(current, rested + 25 * HOUR)
  expect(agentRuns(current)).toBe(false)
  expect(await statusLines(current)).toContainEqual(
    expect.stringMatching(
      /while the chat was idle.*repeating schedule \(Every hour\) "check the queue"/
    )
  )
})

it.each(['fork-bot-chat-auto-close', 'bot-chat-finished'] as const)(
  'names the schedule a bot chat loses to the automatic close %s',
  async (evictedBy) => {
    const current = await restedChat([wakeupIn30()])
    await current.rig.host.close(SESSION, 'evict', { evictedBy })
    expect(agentRuns(current)).toBe(false)
    expect(await statusLines(current)).toContainEqual(
      expect.stringMatching(/when it closed this bot chat automatically.*\/loop wakeup due /)
    )
  }
)

it('closes a bot chat with no schedule automatically without a line', async () => {
  const current = await restedChat([])
  await current.rig.host.close(SESSION, 'evict', { evictedBy: 'fork-bot-chat-auto-close' })
  expect(agentRuns(current)).toBe(false)
  expect((await statusLines(current)).join()).not.toContain('scheduled')
})

it('holds a server update for an hour, then lets it end the schedule and says so', async () => {
  const current = await restedChat([hourlyCron])
  const { host } = current.rig
  const asked = clock
  expect((await host.assessUpdateChats()).blockedIds).toEqual([SESSION])
  clock = asked + 59 * MINUTE
  expect((await host.assessUpdateChats()).blockedIds).toEqual([SESSION])
  clock = asked + 60 * MINUTE
  expect((await host.assessUpdateChats()).blockedIds).toEqual([])
  await current.rig.restartHostProcess()
  expect(await statusLines(current)).toContainEqual(
    expect.stringMatching(/when it closed or restarted.*repeating schedule \(Every hour\)/)
  )
})

it('frees a scheduled chat for an update that has waited its hour', async () => {
  const current = await restedChat([hourlyCron])
  const asked = clock
  await current.rig.host.assessUpdateChats()
  await sweepAt(current, asked + 59 * MINUTE)
  expect(agentRuns(current)).toBe(true)
  await sweepAt(current, asked + 61 * MINUTE)
  expect(agentRuns(current)).toBe(false)
})

it.each(['quit', 'update'] as const)('names a /loop wakeup in the %s question', async (kind) => {
  const current = await restedChat([wakeupIn30()])
  const show = vi.fn(async () => ({ response: 1, checkboxChecked: false }))
  expect(await askBeforeRestart(show, kind, busy(current, kind))).toBe('now')
  expect(show).toHaveBeenCalledWith(
    expect.objectContaining({
      detail: expect.stringMatching(/has scheduled: \/loop wakeup due /)
    })
  )
})

it('lets an install that waits for idle go after an hour with only a schedule left', async () => {
  const current = await restedChat([hourlyCron])
  let poll: (() => void) | undefined
  const guard = new RestartGuard({
    readBusyChats: () => busy(current, 'update'),
    askBeforeRestart: async () => 'cancel',
    askWhileWaiting: async () => 'keep',
    bringForward: () => {},
    quitApp: () => {},
    schedule: (run) => {
      poll = run
      return () => {}
    },
    onProgress: () => {},
    now: () => clock,
    onError: (error) => {
      throw error
    }
  })
  const install = vi.fn()
  expect(guard.whenIdle('update', install)).toBe('waiting')
  clock += 59 * MINUTE
  poll?.()
  await Promise.resolve()
  expect(install).not.toHaveBeenCalled()
  clock += MINUTE
  poll?.()
  await eventually(async () => expect(install).toHaveBeenCalledTimes(1))
})
