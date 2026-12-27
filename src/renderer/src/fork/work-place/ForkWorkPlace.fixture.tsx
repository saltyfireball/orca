// BAD-1471: where work happens, in each view it shows in.
import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { BotItemRow } from '@/components/bots/items/list/BotItemRow'
import { NativeChatMarkdown } from '@/components/native-chat/markdown/NativeChatMarkdown'
import { AgentKanbanCard } from '@/components/dashboard/board/AgentKanbanCard'
import { NativeChatClientAskRequestCard } from '@/components/native-chat/NativeChatClientAskRequestCard'
import type { BotRequestCard } from '../../../../shared/bots/requests/bot-request-card'
import {
  chat,
  fixtureFor,
  HOUR,
  NOW
} from '@/components/bots/sidebar/rows/bot-sidebar-entry-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { Bot } from '../../../../shared/bot-types'
import { mascotAvatar } from '../../../../shared/bot-avatar'
import type { BotItem, BotItemLinkView } from '../../../../shared/bots/items/bot-items'
import { makeTestBotItem } from '../../../../shared/bots/items/bot-item.test-fixture'
import type { DashboardCard } from '../../../../shared/agent-status/presentation/dashboard-snapshot'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'

const MIN = 60_000

const BOT: Bot = {
  id: 'atlas',
  name: 'Atlas',
  hostId: 'local',
  folder: 'atlas',
  folderWorkspaceId: 'fw-atlas',
  agent: 'claude',
  avatar: mascotAvatar('F1'),
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'home',
  sidebarOrder: 0,
  createdAt: 1,
  updatedAt: 1
}

const BUILD_BOX: PublicKnownRuntimeEnvironment = {
  id: 'env-build',
  name: 'build-box',
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: null,
  endpoints: [{ id: 'ws', kind: 'websocket', label: 'WebSocket', endpoint: 'ws://localhost:6768' }],
  preferredEndpointId: 'ws'
}

function worker(
  ref: string,
  title: string,
  state: Extract<BotItemLinkView, { kind: 'dispatch' }>['state'],
  ago: number,
  host: string | null = null
): BotItemLinkView {
  return {
    kind: 'dispatch',
    ref,
    latest: null,
    title,
    state,
    host,
    startedAt: NOW - ago * MIN,
    settledAt: state === 'working' ? null : NOW - MIN,
    report: null,
    pr: null
  }
}

const SNOOZING = { snooze: () => {}, pick: () => {}, dialog: null }

function Row({ item }: { item: BotItem }): React.JSX.Element {
  return (
    <BotItemRow
      bot={BOT}
      item={item}
      stale={false}
      snoozing={SNOOZING}
      unseen={false}
      selected={false}
      selecting={false}
      now={NOW}
      onSelect={() => {}}
      onAction={() => {}}
      workBot={BOT}
    />
  )
}

// Want 1: an In progress item names each worker, its computer and its state; a click opens it.
export const itemsRows = defineFixture({
  width: 420,
  store: { runtimeEnvironments: [BUILD_BOX] },
  render: () => (
    <div role="list" className="@container bg-sidebar p-1">
      <Row
        item={makeTestBotItem(42, {
          title: 'Publish from the report page',
          status: 'working',
          lastActivityAt: NOW - 4 * MIN,
          links: [
            worker(
              'ctx_0a1b2c3d',
              'Report page publish button',
              'working',
              12,
              'runtime:env-build'
            ),
            worker('ctx_1b2c3d4e', 'Review the publish button', 'completed', 30)
          ]
        })}
      />
      <Row
        item={makeTestBotItem(43, {
          title: 'Fix the flaky relay reconnect test',
          status: 'working',
          lastActivityAt: NOW - 9 * MIN,
          links: [worker('ctx_2c3d4e5f', 'Relay reconnect fix', 'working', 9)]
        })}
      />
      <Row
        item={makeTestBotItem(44, {
          title: 'Pick a name for the export menu',
          status: 'needs_you',
          question: { eventId: 'e2', text: 'Export or Share?' },
          lastActivityAt: NOW - 20 * MIN
        })}
      />
    </div>
  )
})

// Want 2: an agent's words name where the work it started runs, and each opens it.
export const chatLinks = defineFixture({
  width: 560,
  render: () => (
    <div className="bg-background p-4">
      <NativeChatMarkdown
        variant="document"
        content={
          'The chat building the service side of ABC-12 has started: [the publish button worker](dispatch:ctx_0a1b2c3d) runs on build-box. ' +
          'Its reviewer is ctx_1b2c3d4e, and I handed the docs to [the docs chat](orca_session_id:5f2c1e7a-docs).'
        }
      />
    </div>
  )
})

const homeKey = folderWorkspaceKey(BOT.folderWorkspaceId)
const workerTree = makeWorktree({
  id: 'repo-1::/abc-12-publish',
  repoId: 'repo-1',
  path: '/abc-12-publish',
  displayName: 'abc-12-publish',
  branch: 'someone/abc-12-publish-button'
})

function card(fields: Partial<DashboardCard>): DashboardCard {
  return {
    paneKey: 'tab-1:leaf-1',
    ptyId: null,
    agentType: 'claude',
    bucket: 'working',
    dotState: 'working',
    task: 'Add the publish button to the report page',
    repoId: 'repo-1',
    worktreeId: workerTree.id,
    tabId: 'tab-1',
    leafId: 'leaf-1',
    repoName: 'reports',
    worktreeName: 'abc-12-publish',
    hostKind: 'remote',
    executionHostId: 'runtime:env-build',
    hostLabel: 'build-box',
    startedAt: NOW - 14 * MIN,
    finishedAt: null,
    stateChangedAt: NOW - 14 * MIN,
    unseen: false,
    ...fields
  }
}

// Want 3: the Agent Dashboard card says whose work it is, its card and its computer.
export const dashboardCards = defineFixture({
  width: 300,
  store: {
    runtimeEnvironments: [BUILD_BOX],
    folderWorkspaces: [
      makeFolderWorkspace({
        id: BOT.folderWorkspaceId,
        projectGroupId: 'bots',
        name: BOT.name,
        folderPath: '/home/me/.orca/bots/atlas'
      })
    ],
    worktreesByRepo: { 'repo-1': [workerTree] },
    workspaceLineageByChildKey: {
      [worktreeWorkspaceKey(workerTree.id)]: {
        childWorkspaceKey: worktreeWorkspaceKey(workerTree.id),
        parentWorkspaceKey: homeKey,
        origin: 'orchestration' as const,
        capture: { source: 'orchestration-context' as const, confidence: 'explicit' as const },
        createdAt: 1
      }
    }
  },
  setup: () => stubBots([BOT]),
  render: () => (
    <div className="flex flex-col gap-2 bg-background p-3">
      <AgentKanbanCard
        card={card({
          paneKey: 'tab-3:leaf-1',
          worktreeId: 'repo-2::/xyz-7-review',
          repoName: 'site',
          worktreeName: 'xyz-7-review',
          task: 'Review the pricing page copy',
          startedAt: NOW - 41 * MIN
        })}
        now={NOW}
        subagentsOpen={false}
        onToggleSubagents={() => {}}
        onOpenTerminal={() => {}}
      />
      <AgentKanbanCard
        card={card({ hostKind: 'local', executionHostId: 'local', hostLabel: undefined })}
        now={NOW}
        subagentsOpen={false}
        onToggleSubagents={() => {}}
        onOpenTerminal={() => {}}
      />
      <AgentKanbanCard
        card={card({
          paneKey: 'tab-2:leaf-1',
          worktreeId: homeKey,
          worktreeName: 'Atlas',
          repoName: 'Atlas',
          hostKind: 'local',
          executionHostId: 'local',
          hostLabel: undefined,
          task: 'Route XYZ-7 to the right bot',
          startedAt: NOW - 3 * MIN
        })}
        now={NOW}
        subagentsOpen={false}
        onToggleSubagents={() => {}}
        onOpenTerminal={() => {}}
      />
    </div>
  )
})

const SERVICE = 'Relay (service on build-box)'

// Want 4: chats with one generated title each say what they are about.
export const sidebarSameTitles = fixtureFor([
  chat('home', 'Home', 'home', {}),
  chat(
    'side-1',
    SERVICE,
    'side',
    {},
    { tab: true, asked: 'Filed ABC-12 for the export menu', lastActiveAt: NOW - HOUR }
  ),
  chat(
    'side-2',
    SERVICE,
    'side',
    {},
    {
      tab: true,
      asked: 'Can you check why the nightly deploy stopped?',
      lastActiveAt: NOW - 2 * HOUR
    }
  ),
  chat(
    'side-3',
    SERVICE,
    'side',
    {},
    { tab: true, asked: 'XYZ-7 is ready for a review', lastActiveAt: NOW - 3 * HOUR }
  ),
  chat('side-4', 'Fix the header copy', 'side', {}, { tab: true, lastActiveAt: NOW - 4 * HOUR })
])

const HANDED: BotRequestCard = {
  toBotId: 'Pilot',
  toBotName: 'Pilot',
  purpose: 'handoff',
  subject: 'Build the export page',
  messageId: 'msg_0a1b2c3d4e5f',
  client: { installationId: 'install-this', computer: 'Laptop' }
}

// A handoff to a bot on this computer, admitted into its chat: the name opens that chat.
export const handedTo = defineFixture({
  width: 560,
  setup: () =>
    stubBots([BOT], undefined, {
      results: {
        'status.get': { hostDescriptor: { installationId: 'install-this' } },
        'bots.request.outcome': {
          outcome: null,
          answer: null,
          mailIds: [],
          chatId: '66666666-6666-4666-8666-666666666666'
        }
      }
    }),
  render: () => (
    <div className="flex flex-col gap-1 p-3">
      <NativeChatClientAskRequestCard
        card={HANDED}
        client={HANDED.client!}
        cardId="fixture-handed"
        timestamp={NOW - 2 * MIN}
      />
      <NativeChatClientAskRequestCard
        card={{
          ...HANDED,
          toBotId: 'Scout',
          toBotName: 'Scout',
          client: { installationId: 'install-other', computer: 'Build box' }
        }}
        client={{ installationId: 'install-other', computer: 'Build box' }}
        cardId="fixture-handed-other"
        timestamp={NOW - MIN}
      />
    </div>
  )
})
