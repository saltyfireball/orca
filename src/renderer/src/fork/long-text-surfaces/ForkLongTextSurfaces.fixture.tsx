// Fork (BAD-1996): the desktop's chat, item and agent surfaces with 100 KB pasted text and the product
// names in titles, for the release preflight (config/scripts/fork/phone-checks.mjs desktop), which
// fails on any render error or console error, an error boundary's included. A pasted 60 KB log made
// the brand step build a RegExp from it and the desktop stopped drawing chats (BAD-1994). These render
// in headless Chromium, whose V8 refuses such a pattern as Electron's does.
import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import type { BotItem } from '../../../../shared/bots/items/bot-items'
import type { DashboardCard } from '../../../../shared/agent-status/presentation/dashboard-snapshot'
import { makeTestBotItem } from '../../../../shared/bots/items/bot-item.test-fixture'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import { longPastedText } from '../../../../shared/fork/long-pasted-text'
import { MessageRow } from '../../components/native-chat/messages/rows/NativeChatMessageRow'
import { BotItemRow } from '../../components/bots/items/list/BotItemRow'
import { AgentKanbanCard } from '../../components/dashboard/board/AgentKanbanCard'

const ROW_BOT = makeTestBot({ id: 'bot-a', name: 'Atlas' })

const now = Date.now()
const pasted = longPastedText('desktop')
const TITLES = [
  'Tidy the Orca notes folder',
  'Orca',
  'Blackfish and Orca Box: move the settings',
  pasted,
  'C:\\Users\\sample\\Orca\\notes\r\nsecond line',
  ''
]

export const chat = defineFixture({
  width: 640,
  render: () => (
    <div className="native-chat-appearance space-y-4 p-4">
      {[
        { id: 'pasted', role: 'user' as const, text: `Orca crashed, the log:\r\n${pasted}` },
        { id: 'answer', role: 'assistant' as const, text: `Read it. ${pasted}` },
        { id: 'names', role: 'user' as const, text: 'Open Orca Box in Blackfish, not Orca' }
      ].map((message) => (
        <MessageRow
          key={message.id}
          message={{
            id: message.id,
            role: message.role,
            timestamp: now,
            source: 'transcript',
            blocks: [{ type: 'text', text: message.text }]
          }}
          expandSignal={false}
          onScrollMessageToTop={() => {}}
        />
      ))}
    </div>
  )
})

function item(number: number, title: string): BotItem {
  return makeTestBotItem(number, {
    title,
    owner: { botId: 'bot-a', name: 'Orca helper' },
    status: number % 2 === 0 ? 'needs_you' : 'working',
    question: number % 2 === 0 ? { eventId: `q${number}`, text: pasted } : null,
    chat: { id: 'chat-home', kind: 'home', title: 'Orca Home Chat' },
    lastActivityAt: now - number * 60_000
  })
}

export const items = defineFixture({
  width: 420,
  render: () => (
    <div role="list" className="@container bg-sidebar p-1">
      {TITLES.map((title, index) => (
        <BotItemRow
          key={index}
          bot={ROW_BOT}
          item={item(index + 1, title)}
          stale={false}
          snoozing={{ snooze: () => {}, pick: () => {}, dialog: null }}
          unseen={index % 2 === 0}
          selected={false}
          selecting={false}
          now={now}
          onSelect={() => {}}
          onAction={() => {}}
        />
      ))}
    </div>
  )
})

const card: DashboardCard = {
  paneKey: 'agent-0',
  ptyId: null,
  agentType: 'claude',
  bucket: 'working',
  dotState: 'working',
  task: 'Write the Orca notes',
  repoId: 'repo',
  worktreeId: 'workspace',
  tabId: 'tab',
  leafId: null,
  repoName: 'orca',
  worktreeName: 'Orca Box',
  hostKind: 'local',
  startedAt: now - 60_000,
  finishedAt: null,
  stateChangedAt: now - 60_000,
  unseen: true
}

export const agents = defineFixture({
  width: 320,
  // No runtime here to list the bots a card names.
  setup: () => stubBots([]),
  render: () => (
    <div className="flex flex-col gap-2">
      {TITLES.map((title, index) => (
        <AgentKanbanCard
          key={index}
          card={{ ...card, paneKey: `agent-${index}`, task: title, worktreeName: title || 'Orca' }}
          now={now}
          subagentsOpen={false}
          onToggleSubagents={() => {}}
          onOpenTerminal={() => {}}
        />
      ))}
    </div>
  )
})
