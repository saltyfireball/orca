// BAD-2360: a schedule of a Claude chat kept over a quit must not end without a word when the
// background service's idle stop ends the agent. The real host, journal and relay checks over a
// scripted Claude CLI and a scripted background service.
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  daemon,
  relay
} from '../../native-chat/agent-session-wire/host/testing/provider-relay-kept-run.test-fixture'
import type { ProviderRelayExit } from '../../daemon/protocol/daemon-provider-relay-protocol'
import { ClaudeLiveSchedules } from '../../claude/child-work/claude-live-schedules'
import { CLAUDE_RELAY_WORK_MARKERS } from '../../claude/relay/claude-relay-markers'
import {
  installProviderRelayRoute,
  setProviderRelayRunPlacement
} from '../../provider-relay/app-provider-relays'
import { track } from '../../provider-relay/provider-relay-attached-agents'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import { createClaudeOpenTurnChat } from '../plan-mode/claude-open-turn-chat.test-fixture'
import { forkTakeKeptSchedules } from './kept-schedules'

const MINUTE = 60_000
const IDLE_STOP = 30 * MINUTE

type Chat = Awaited<ReturnType<typeof createClaudeOpenTurnChat>>
let chat: Chat | undefined
let clock = NOW
let exit: ProviderRelayExit | null = null
let listed = true
/** A start of its own for each test: an answer is reused for two seconds. */
let instance = ''
let starts = 0

beforeEach(() => {
  clock = NOW
  exit = null
  listed = true
  starts += 1
  instance = `daemon-start-${starts}`
  const service = daemon(instance, () =>
    listed ? [{ ...relay('r-1', exit), chatKey: SESSION, agent: 'claude-code', ackedSeq: 19 }] : []
  )
  installProviderRelayRoute({
    current: async () => null,
    all: async () => [service],
    appVersion: 'test',
    idleStopMs: () => IDLE_STOP
  })
})
afterEach(async () => {
  forkTakeKeptSchedules(SESSION)
  await chat?.rig.dispose()
  chat = undefined
  installProviderRelayRoute(null)
})

const idleStopped: ProviderRelayExit = { code: 0, signal: null, idleStopped: true }

const wakeupIn = (minutes: number) => ({
  name: 'ScheduleWakeup',
  input: { delaySeconds: minutes * 60, prompt: 'look again' },
  result: { scheduledFor: NOW + minutes * MINUTE }
})
const cronIn = (minutes: number) => ({
  name: 'CronCreate',
  input: { cron: '0 9 * * *', prompt: 'check the queue', recurring: false },
  result: { id: 'job1', recurring: false, nextFireAt: NOW + minutes * MINUTE }
})

/** A chat at rest whose agent the background service holds, after a turn in which Claude ran `tools`. */
async function keptChat(...tools: { name: string; input: object; result: object }[]) {
  const child = Object.assign(new EventEmitter(), {
    relayId: 'r-1',
    exited: null,
    detach: async () => {}
  })
  const current = await createClaudeOpenTurnChat('acceptEdits', {
    now: () => clock,
    onAgentStart: () => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a quit reads only these members
      track(SESSION, child as unknown as RelayedProviderChild, CLAUDE_RELAY_WORK_MARKERS, instance)
      setProviderRelayRunPlacement(SESSION, {
        kind: 'relayed',
        relayId: 'r-1',
        daemon: { instance, pid: process.pid, startedAtMs: 1 }
      })
    }
  })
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

async function scheduleLines(current: Chat): Promise<string[]> {
  const page = await current.rig.host.history({ sessionId: SESSION, direction: 'tail' })
  return page.ok
    ? page.page.items.flatMap(({ body }) =>
        body.kind === 'status' && 'text' in body && body.text.includes('had scheduled')
          ? [body.text]
          : []
      )
    : []
}

it('says on reopening which schedule the idle stop ended, once over two reopenings', async () => {
  const current = await keptChat(cronIn(120))
  await current.rig.quitRestartHostProcess()
  exit = idleStopped
  clock = NOW + 180 * MINUTE
  expect(await scheduleLines(current)).toEqual([
    expect.stringMatching(/while the chat was idle, .*one-time schedule due .*"check the queue"/)
  ])
  await current.rig.crashRestartHostFromDisk()
  expect(await scheduleLines(current)).toHaveLength(1)
})

it('says so too when the background service itself has gone since', async () => {
  const current = await keptChat(cronIn(120))
  await current.rig.quitRestartHostProcess()
  listed = false
  clock = NOW + 180 * MINUTE
  expect(await scheduleLines(current)).toEqual([
    expect.stringMatching(/^This chat's agent was stopped while Orca was closed, /)
  ])
})

it('stops a chat with no schedule without a line', async () => {
  const current = await keptChat()
  await current.rig.quitRestartHostProcess()
  exit = idleStopped
  clock = NOW + 60 * MINUTE
  expect(await scheduleLines(current)).toEqual([])
})

it('does not call a wakeup lost that fired before the agent ended', async () => {
  const current = await keptChat(wakeupIn(20), cronIn(60 * 48))
  await current.rig.quitRestartHostProcess()
  exit = { ...idleStopped, capStopped: true }
  clock = NOW + 30 * 60 * MINUTE
  const lines = await scheduleLines(current)
  expect(lines).toEqual([expect.stringContaining('check the queue')])
  expect(lines.join()).not.toContain('wakeup')
})

it('hands the schedules back to an agent that still runs, with no line', async () => {
  const current = await keptChat(cronIn(120))
  await current.rig.quitRestartHostProcess()
  clock = NOW + 10 * MINUTE
  expect(await scheduleLines(current)).toEqual([])
  const again = new ClaudeLiveSchedules(true, forkTakeKeptSchedules(SESSION))
  expect(again.pending(clock)).toEqual([
    expect.objectContaining({ id: 'job1', kind: 'once', prompt: 'check the queue' })
  ])
})
