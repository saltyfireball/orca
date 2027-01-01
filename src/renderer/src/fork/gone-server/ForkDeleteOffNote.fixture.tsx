import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { BotGroupMembersDialog } from '@/components/bots/groups/BotGroupMembersDialog'
import { BotSettingsView } from '@/components/bots/settings-view/BotSettingsView'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { stampBotGroupHost } from '@/lib/bot-group-catalog-snapshot'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

// A server that no longer exists, still named by its bots and group.
const HOST: ExecutionHostId = 'runtime:build-box'

const bot = (id: string, name: string): Bot => ({
  id,
  name,
  hostId: 'local',
  folder: id,
  folderWorkspaceId: `fw-${id}`,
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
})
const bots = [bot('helper', 'Helper'), bot('notes', 'Release notes')]

const group: BotGroup = {
  id: 'crew',
  name: 'Crew',
  hostId: 'local',
  revision: 1,
  folder: 'crew',
  folderWorkspaceId: 'fw-crew',
  createdAt: 1,
  members: bots.map(({ id }) => ({ botId: id, sessionId: `s-${id}` })),
  threads: [],
  replyMode: { kind: 'mentions' }
}

const nothing = (): void => {}
const gone = {
  store: {
    runtimeEnvironments: [
      {
        id: 'build-box',
        name: 'Build box',
        createdAt: 1,
        updatedAt: 1,
        lastUsedAt: null,
        runtimeId: null,
        endpoints: [],
        preferredEndpointId: 'build-box'
      }
    ],
    runtimeStatusByEnvironmentId: new Map([['build-box', { status: null, checkedAt: 1 }]])
  },
  setup: () => {
    stubBots([])
    setBotHostListing({ hosts: [{ hostId: HOST, state: 'live' }], updateNeeded: [] })
    publishBots(bots, { threadReplies: false, webhooks: undefined }, HOST)
    setBotHostListing({ hosts: [{ hostId: HOST, state: 'offline' }], updateNeeded: [] })
  }
}

export const botSettings = defineFixture({
  ...gone,
  width: 420,
  interact: () => document.querySelector('p:last-child')?.scrollIntoView(),
  render: () => (
    <ConfirmationDialogProvider>
      <BotSettingsView
        bot={stampBotHost(HOST, bots[0])}
        host="page"
        onExit={nothing}
        onDeleted={nothing}
      />
    </ConfirmationDialogProvider>
  )
})

export const memberDialog = defineFixture({
  ...gone,
  width: 560,
  render: () => (
    <ConfirmationDialogProvider>
      <BotGroupMembersDialog group={stampBotGroupHost(HOST, group)} onClose={nothing} />
    </ConfirmationDialogProvider>
  )
})
