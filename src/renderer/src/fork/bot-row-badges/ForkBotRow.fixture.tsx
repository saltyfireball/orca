import { defineFixture } from '../../component-fixtures/component-fixture'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { BotRow } from '@/components/bots/sidebar/rows/BotRow'
import { BotGroupRow } from '@/components/bots/sidebar/rows/BotGroupRow'
import type { BotGroup } from '../../../../shared/bots/groups/bot-group'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { Bot } from '../../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

const now = Date.now()

function bot(id: string, name: string, paused = false): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: null,
    paused,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `chat-${id}`,
    createdAt: 1,
    updatedAt: 1
  }
}

const idle = { ...bot('idle', 'Idle bot'), forkRowColor: '#a855f7' }
const asking = bot('asking', 'Needs you bot')
const working = bot('working', 'Working bot')
const tinted = { ...bot('tinted', 'Colored bot'), forkRowColor: '#14b8a6' }
const paused = bot('paused', 'Paused bot', true)
const bots = [idle, asking, working, tinted, paused]

function entry(owner: Bot, state: AgentStatusEntry['state']): AgentStatusEntry {
  return {
    paneKey: chatPaneKey(`chat-${owner.id}`),
    worktreeId: folderWorkspaceKey(owner.folderWorkspaceId),
    agentType: 'claude',
    state,
    prompt: 'Delete the stale branches?',
    updatedAt: now - 10_000,
    stateStartedAt: now - 10_000,
    stateHistory: []
  }
}

export const botRowBadges = defineFixture({
  width: 320,
  store: {
    agentStatusByPaneKey: acceptedAgentStatuses(
      [entry(asking, 'blocked'), entry(working, 'working'), entry(tinted, 'working')].map((e) => [
        e.paneKey,
        e
      ])
    )
  },
  setup: () => {
    publishBots(bots, { threadReplies: false, webhooks: undefined, waits: {} })
  },
  render: () => (
    <ConfirmationDialogProvider>
      <div className="flex flex-col gap-1 bg-worktree-sidebar p-2 text-worktree-sidebar-foreground">
        {bots.map((owner) => (
          <BotRow
            key={owner.id}
            bot={owner}
            home={makeFolderWorkspace({
              id: owner.folderWorkspaceId,
              name: owner.name,
              folderPath: `/bots/${owner.folder}`
            })}
            isActive={false}
            onOpen={() => {}}
          />
        ))}
      </div>
    </ConfirmationDialogProvider>
  )
})

// BAD-1159: colors saved on the bot record and beside the group record, a group with none.
const scout = { ...bot('scout', 'Scout'), forkRowColor: '#3b82f6' }
const ledger = { ...bot('ledger', 'Ledger'), forkRowColor: '#f97316' }
const beacon = { ...bot('beacon', 'Beacon'), forkRowColor: '#d946ef' }

function group(id: string, name: string, members: Bot[], color?: string): BotGroup {
  return {
    id,
    name,
    hostId: 'local',
    revision: 1,
    folder: `group-${id}`,
    folderWorkspaceId: `fw-${id}`,
    createdAt: 1,
    members: members.map((member) => ({ botId: member.id, sessionId: `room-${member.id}` })),
    replyMode: { kind: 'all' },
    latest: { authorName: 'Scout', text: 'Release notes are drafted.', at: now - 120_000 },
    ...(color ? { forkRowColor: color } : {})
  }
}

const rooms = [
  { group: group('harbor', 'Harbor', [scout, ledger], '#14b8a6'), members: [scout, ledger] },
  { group: group('lighthouse', 'Lighthouse', [ledger, beacon]), members: [ledger, beacon] }
]

export const botAndGroupRowColors = defineFixture({
  width: 320,
  setup: () => {
    publishBots([scout, ledger, beacon], { threadReplies: false, webhooks: undefined, waits: {} })
  },
  render: () => (
    <ConfirmationDialogProvider>
      <div className="flex flex-col gap-1 bg-worktree-sidebar p-2 text-worktree-sidebar-foreground">
        {[scout, ledger, beacon].map((owner) => (
          <BotRow
            key={owner.id}
            bot={owner}
            home={makeFolderWorkspace({
              id: owner.folderWorkspaceId,
              name: owner.name,
              folderPath: `/bots/${owner.folder}`
            })}
            isActive={false}
            onOpen={() => {}}
          />
        ))}
        {rooms.map(({ group: room, members }) => (
          <BotGroupRow
            key={room.id}
            group={room}
            home={makeFolderWorkspace({
              id: room.folderWorkspaceId,
              name: room.name,
              folderPath: `/bots/${room.folder}`
            })}
            members={members}
            isActive={false}
            onOpen={() => {}}
            onManageMembers={() => {}}
            onDelete={() => {}}
          />
        ))}
      </div>
    </ConfirmationDialogProvider>
  )
})
