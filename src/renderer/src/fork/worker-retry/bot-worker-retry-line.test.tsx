// @vitest-environment happy-dom
// BAD-1478 (BAD-681's retry line in the bot panel): a bot's worker row in the Chats tree says which
// retry it is, why its worker ended and whether Orca waits, restarted it or gave up, in the worker
// island's words (BAD-1394). The worker goes through the tree schema the host's answer is parsed
// with, then the panel's own row, so the test fails if the row stops reading forkRetry.
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BotChatTreeWorkerRow } from '@/components/bots/chat-tree/BotChatTreeWorkerRow'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import { BotChatTreeReadSchema } from '../../../../shared/bots/chat-tree/bot-chat-tree-schema'
import type { BotChatTreeWorker } from '../../../../shared/bots/chat-tree/bot-chat-tree'

afterEach(cleanup)

const REASON = 'the provider returned an overloaded error'

function parsedWorker(state: BotChatTreeWorker['state'], forkRetry?: unknown): BotChatTreeWorker {
  const tree = BotChatTreeReadSchema.parse({
    workspaceChats: {},
    chats: [
      {
        chatId: 'chat-1',
        title: 'Release notes',
        origin: 'home',
        live: 'idle',
        lastActiveAt: 1,
        unread: false,
        closed: false,
        running: [],
        runningTotal: 0,
        finished: [
          {
            key: 'worker:attempt-1',
            title: 'Port the importer',
            branch: 'port-importer',
            state,
            startedAt: 1,
            settledAt: 2,
            dispatchId: 'attempt-1',
            ...(forkRetry ? { forkRetry } : {})
          }
        ],
        finishedTotal: 1,
        failedTotal: 1
      }
    ]
  })
  return tree.chats[0].finished[0]
}

function line(worker: BotChatTreeWorker, showChat = false) {
  const view = render(
    <TooltipProvider>
      <BotChatTreeWorkerRow
        bot={makeTestBot()}
        worker={worker}
        chat="Release notes"
        showChat={showChat}
      />
    </TooltipProvider>
  )
  return view.container.querySelector<HTMLElement>('[data-bot-worker-retry]')
}

describe("the retry line of a bot's worker in the bot panel", () => {
  it('shows a waiting retry with its try, time and reason', () => {
    const dueAt = new Date(2026, 11, 5, 14, 5).toISOString()
    const retry = line(
      parsedWorker('failed', { attempt: 1, reason: REASON, state: 'waiting', side: 'ended', dueAt })
    )
    expect(retry?.dataset.retryState).toBe('waiting')
    expect(retry?.textContent).toMatch(/^Retry 1 waits until .+: the provider returned/)
    expect(retry?.className).not.toContain('text-destructive')
  })

  it('says, in red, that Orca gave up on a worker', () => {
    const retry = line(
      parsedWorker('failed', {
        attempt: 2,
        reason: REASON,
        state: 'gave-up',
        side: 'ended',
        detail: 'the limit was reached'
      })
    )
    expect(retry?.textContent).toBe(`Gave up at retry 2 (the limit was reached): ${REASON}`)
    expect(retry?.className).toContain('text-destructive')
  })

  it('names the retry a restarted worker is, after the chat a search hit names', () => {
    const retry = line(
      parsedWorker('done', { attempt: 1, reason: REASON, state: 'restarted', side: 'restart' }),
      true
    )
    expect(retry?.textContent).toBe(`Release notes · Retry 1, started after: ${REASON}`)
  })

  it('shows no retry line for a worker that never retried', () => {
    expect(line(parsedWorker('failed'))).toBeNull()
  })
})
