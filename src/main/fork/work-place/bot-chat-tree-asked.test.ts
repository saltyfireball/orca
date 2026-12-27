// BAD-1471: a bot's chat tree carries each chat's last ask, which tells chats with one title apart.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { forkSidebarChatTells } from '../../../shared/fork/work-place'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import '../../runtime/orchestration/db/contract-constants'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import { createBotChatTreeIndex } from '../../bots/chat-tree/bot-chat-tree-index'

let dir: string | undefined
let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('gives each chat its last ask, so two chats with one title read apart', () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-tree-asked-'))
  const orchestration = new OrchestrationDb(join(dir, 'orchestration.db'))
  db = orchestration
  const bot = makeTestBot()
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  const chat = (name: string, prompt: string) => {
    const base = agentSessionRecordFixture(
      agentSessionLeaseFixture({ sessionId: testOrcaSessionId(name) })
    )
    return agentSessionConversationView({
      ...base,
      conversationName: 'Relay (service on build-box)',
      location: { ...base.location, workspaceId: home },
      lastTurn: { state: 'settled', outcome: 'success', at: 10, prompt, reply: 'On it.' }
    })
  }
  const records = [
    chat('first-chat', 'Please file **ABC-12** for the header'),
    chat('second-chat', 'Check the deploy log')
  ]
  const index = createBotChatTreeIndex({
    bots: () => [bot],
    records: () => ({
      getRecord: (id) => records.find((record) => record.sessionId === id) ?? null,
      listRecords: () => records,
      onRecordsChanged: () => () => {}
    }),
    db: () => orchestration,
    backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
    inputs: () => ({ bot, workspaceId: home, links: [], automationById: new Map(), runs: [] }),
    changed: () => {}
  })

  const chats = [...index.base(bot).chats.values()]
  expect(chats.map((row) => row.asked)).toEqual([
    'Please file ABC-12 for the header',
    'Check the deploy log'
  ])
  expect([...forkSidebarChatTells(chats).values()]).toEqual(['ABC-12', 'Check the deploy log'])
  index.dispose()
})
