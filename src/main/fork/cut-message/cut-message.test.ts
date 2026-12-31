// BAD-2311: a message Claude had not saved when Orca stopped is sent once after the restart, or
// waits as Not confirmed. The real host, journal and transcript lookup; the agent is scripted.
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../shared/app-lifecycle/app-environment', async (original) => ({
  ...(await original<object>()),
  getAppEnvironment: () => ({ getPath: () => paths.userData, getVersion: () => '0.0.0' }),
  hasAppEnvironment: () => true
}))

import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { forkCardNotConfirmed } from '../../../shared/fork/cut-message'
import { claudePromptUuidForSubmission } from '../../claude/structured/lifecycle/claude-structured-session-id'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { claudeAndCodexDeclared } from '../../native-chat/agent-session-wire/providers/testing/structured-agent-session-adapter-router.test-fixture'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from '../pause-all/pause-all-state'
import { findClaudeCutMessages } from './claude-cut-messages'
import { FORK_CUT_MESSAGE_MAX_AGE_MS } from './recover-cut-messages'

let rig: QueuedMessageTestRig | undefined
let home = ''
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'orca-cut-message-'))
  paths.userData = home
  await mkdir(join(home, 'projects', '-workspace'), { recursive: true })
  resetForkPauseAllCacheForTests()
})
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
  vi.restoreAllMocks()
  await rm(home, { recursive: true, force: true })
})

type Rig = QueuedMessageTestRig
type End = 'quit' | 'crash'

const transcript = () => join(home, 'projects', '-workspace', `${THREAD}.jsonl`)
const promptRow = (id: string) =>
  `${JSON.stringify({
    type: 'user',
    uuid: claudePromptUuidForSubmission(SESSION, agentJournalSubmissionKey(id)),
    sessionId: THREAD,
    message: { role: 'user', content: 'x' }
  })}\n`

async function chat(): Promise<Rig> {
  const agents = claudeAndCodexDeclared()
  Object.assign(agents.registration('claude')!.adapter, {
    forkFindCutMessages: findClaudeCutMessages
  })
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    recoveryCapsule: true,
    probeOwner: async () => ({ outcome: 'exit-observed' }),
    hostDeps: { agents },
    attach: { accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: home } }
  })
  return rig
}

/** One answered turn, saved in Claude's transcript. */
async function answeredTurn(current: Rig): Promise<void> {
  const id = await current.workingSend()
  await current.settleAccepted(id, 'first')
  await writeFile(transcript(), promptRow(id))
}

async function restart(current: Rig, end: End): Promise<void> {
  await (end === 'quit' ? current.quitRestartHostProcess() : current.crashRestartHostFromDisk())
  await current.host.reconcileRestartLeases()
  await current.drafts()
}

const dispatched = (current: Rig) =>
  current.dispatch.mock.calls.map(([{ body }]) =>
    body.blocks.map((block) => (block.type === 'text' ? block.text : block.type)).join('+')
  )

async function cards(current: Rig) {
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  return page.ok ? (page.page.queuedMessages ?? []) : []
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 150))

it.each(['quit', 'crash'] as const)('sends a first message once after a %s', async (end) => {
  const current = await chat()
  await current.workingSend({ imagePath: '/tmp/shot.png' })
  await restart(current, end)
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(2))
  await settle()
  expect(dispatched(current)).toEqual(['work on this+image-ref', 'work on this+image-ref'])
  expect(current.dispatch.mock.calls[1]![0].clientMessageId).not.toBe(
    current.dispatch.mock.calls[0]![0].clientMessageId
  )
  expect(await current.restartOffers()).toEqual([])
})

it('sends a later message, and one from a queued card, once', async () => {
  const current = await chat()
  await answeredTurn(current)
  await current.workingSend()
  await restart(current, 'crash')
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(3))
  // The resend came from a card; cut again, it comes back to that card.
  await restart(current, 'crash')
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(4))
  await settle()
  expect(current.dispatch).toHaveBeenCalledTimes(4)
  expect(await cards(current)).toEqual([])
})

it('never repeats a message its transcript holds', async () => {
  const current = await chat()
  await answeredTurn(current)
  await appendFile(transcript(), promptRow(await current.workingSend()))
  await restart(current, 'crash')
  await settle()
  expect(current.dispatch).toHaveBeenCalledTimes(2)
  expect(await cards(current)).toEqual([])
})

it.each(['no transcript', 'half a line', 'an answer'] as const)(
  'shows Not confirmed, and waits for Send again, with %s',
  async (doubt) => {
    const current = await chat()
    await answeredTurn(current)
    const id = await current.workingSend()
    if (doubt === 'no transcript') {
      await rm(transcript())
    } else if (doubt === 'half a line') {
      await appendFile(transcript(), promptRow(id).slice(0, 20))
    } else {
      current
        .providerEvents()
        .appendItem(
          { provider: 'claude', sessionId: THREAD, uuid: 'answer' },
          { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'On it' }] },
          { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
      await current.host.flushStreamedEvents(SESSION)
    }
    await restart(current, 'crash')
    const [card] = await cards(current)
    expect(card && forkCardNotConfirmed(card)).toBe(true)
    await settle()
    expect(current.dispatch).toHaveBeenCalledTimes(2)
    void current.sendNow(card!.messageId)
    await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(3))
    expect(dispatched(current).at(-1)).toBe('work on this')
  }
)

it('holds the resend while Pause all is on, and sends it once at resume', async () => {
  const current = await chat()
  await current.workingSend()
  await writeForkPauseAll(true, { by: 'test' })
  await restart(current, 'crash')
  await settle()
  expect(current.dispatch).toHaveBeenCalledTimes(1)
  await writeForkPauseAll(false, { by: 'test' })
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(2))
})

it('leaves a message from an older run alone', async () => {
  const current = await chat()
  await current.workingSend()
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + FORK_CUT_MESSAGE_MAX_AGE_MS + 1)
  await restart(current, 'crash')
  await settle()
  expect(current.dispatch).toHaveBeenCalledTimes(1)
  expect(await cards(current)).toEqual([])
})
