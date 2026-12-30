// Fork (BAD-1996): host replies the release preflight hands the shipped phone app. The agent rows go
// through the host's own row builder (attachRuntimeWorktreeAgentRows), and every reply is typed by the
// host's contracts, so a field this commit adds or retypes reaches the phone as the host would send it.
// Three sets: plain, Windows-shaped (backslash paths, drive letters, CRLF) and adversarial (titles
// naming the product, 100 KB values, empty and null fields, hidden and direction characters).
import type {
  RuntimeWorktreePsResult,
  RuntimeWorktreePsSummary
} from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { AgentListPublication } from '../../../shared/agent-status/presentation/agent-list-status'
import type { Bot } from '../../../shared/bot-types'
import type { BotItem } from '../../../shared/bots/items/bot-items'
import type { BotItemsListRead } from '../../../shared/bots/items/bot-item-schema'
import { longPastedText } from '../../../shared/fork/long-pasted-text'
import { RUNTIME_CAPABILITIES } from '../../../shared/remote-runtime/protocol/protocol-version'
import { attachRuntimeWorktreeAgentRows } from '../../runtime/workspaces/process-listing/runtime-worktree-agent-rows'
import type { RuntimeWorktreeAgentSource } from '../../runtime/workspaces/process-listing/runtime-worktree-agent-source'

export const PHONE_HOST_DATA_FORMAT = 1

/** One paired computer as the phone stores it after pairing, from the host's status reply. */
export type PhoneCompatHost = {
  id: string
  name: string
  endpoint: string
  platform: NodeJS.Platform
}

export type PhoneHostDataSet = {
  name: 'plain' | 'windows' | 'adversarial'
  host: PhoneCompatHost
  /** Each method's success result, as the host's dispatcher would put it in `{ ok: true, result }`. */
  replies: {
    'status.get': Partial<RuntimeStatus> & { machineName: string; hostPlatform: NodeJS.Platform }
    'worktree.ps': RuntimeWorktreePsResult
    'bots.list': {
      bots: Bot[]
      botsEnabled: boolean
      hideBotCreatedWorkspaces: boolean
      waits: Record<string, { label: string; by?: number }[]>
      needsYou: Record<string, number>
    }
    'bots.items.owner.list': BotItemsListRead
  }
}

export type PhoneHostData = { format: typeof PHONE_HOST_DATA_FORMAT; sets: PhoneHostDataSet[] }

const NOW = 1_800_000_000_000
const MINUTE = 60_000

type Shape = {
  name: PhoneHostDataSet['name']
  machine: string
  platform: NodeJS.Platform
  path: (folder: string) => string
  title: (base: string, i: number) => string
  text: (base: string) => string
  /** A nullable field's value: null in the adversarial set, else the given text. */
  maybe: (value: string) => string | null
}

const HIDDEN = '\u200b\u202e\u2066'

const SHAPES: Shape[] = [
  {
    name: 'plain',
    machine: 'Studio desk',
    platform: 'darwin',
    path: (folder) => `/Users/sample/code/${folder}`,
    title: (base) => base,
    text: (base) => base,
    maybe: (value) => value
  },
  {
    name: 'windows',
    machine: 'WORKSTATION-07',
    platform: 'win32',
    path: (folder) => `C:\\Users\\sample\\code\\${folder}`,
    title: (base, i) => (i % 2 === 0 ? `${base} in D:\\work\\${base}` : base),
    text: (base) => `${base}\r\nsecond line\r\nC:\\Program Files\\Tool\\tool.exe --flag`,
    maybe: (value) => `${value}\r\n`
  },
  {
    name: 'adversarial',
    machine: `Orca Box ${HIDDEN}`,
    platform: 'linux',
    path: (folder) => `/home/sample/Orca/${folder}`,
    title: (base, i) =>
      [
        `Tidy the Orca notes for ${base}`,
        'Orca',
        '',
        `Blackfish and Orca Box: ${base}`,
        longPastedText(`title-${base}`),
        `${HIDDEN}${base}${HIDDEN}`
      ][i % 6]!,
    text: (base) => longPastedText(base),
    maybe: () => null
  }
]

function psRow(shape: Shape, index: number, folder: string): RuntimeWorktreePsSummary {
  const worktreeId = `repo-${index}::${shape.path(folder)}`
  return {
    worktreeId,
    workspaceKind: 'git',
    repoId: `repo-${index}`,
    repo: shape.title(folder, index + 1),
    path: shape.path(folder),
    branch: shape.name === 'adversarial' ? `orca/${longPastedText('branch', 2_000)}` : 'main',
    terminalPlatform: shape.platform,
    isArchived: false,
    isMainWorktree: index === 0,
    hasHostSidebarActivity: true,
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: shape.title(folder, index),
    workspaceStatus: '',
    sortOrder: index,
    lastActivityAt: NOW - index * MINUTE,
    linkedIssue: null,
    linkedPR:
      shape.name === 'plain'
        ? null
        : { number: 42, state: 'open', title: shape.title('Orca pull request', index) },
    linkedLinearIssue: null,
    linkedGitLabMR: null,
    linkedGitLabIssue: null,
    comment: shape.text('Workspace note'),
    isPinned: index === 0,
    isActive: true,
    unread: index % 2 === 0,
    liveTerminalCount: 2,
    hasAttachedPty: true,
    lastOutputAt: NOW - MINUTE,
    preview: shape.text('Last output'),
    status: 'working',
    agents: []
  }
}

const AGENT_STATES = ['working', 'blocked', 'waiting', 'done', 'working', 'done'] as const
const LIST_STATUS = ['working', 'blocked', 'waiting', 'done', 'monitoring', 'failed'] as const

function agentSource(shape: Shape, worktreeId: string, index: number): RuntimeWorktreeAgentSource {
  const paneKey = `tab-${index}:${index}`
  const state = AGENT_STATES[index % AGENT_STATES.length]!
  const agentType = ['claude', 'codex', null, 'gemini'][index % 4] ?? null
  const prompt = shape.title('Write the release notes', index)
  return {
    status: {
      paneKey,
      worktreeId,
      connectionId: null,
      state,
      agentType: agentType ?? undefined,
      prompt,
      receivedAt: NOW,
      stateStartedAt: NOW - index * MINUTE
    },
    paneKey,
    worktreeId,
    connectionId: null,
    state,
    agentType,
    prompt,
    lastAssistantMessage: shape.maybe(shape.text('Finished the Orca changes')),
    toolName: index % 3 === 0 ? 'Bash' : null,
    toolInput: index % 3 === 0 ? shape.text('rg -n "Orca" src') : null,
    interrupted: index % 5 === 4,
    stateStartedAt: NOW - index * MINUTE,
    updatedAt: NOW - index * MINUTE
  }
}

function worktreePs(shape: Shape): RuntimeWorktreePsResult {
  const rows = ['notes-app', 'Orca', 'release tools'].map((folder, i) => psRow(shape, i, folder))
  const summaries = new Map(rows.map((row) => [row.worktreeId, row]))
  const sources = new Map<string, RuntimeWorktreeAgentSource>()
  const verdicts: AgentListPublication['verdicts'] = {}
  rows.forEach((row, rowIndex) => {
    for (let i = 0; i < 6; i += 1) {
      const index = rowIndex * 6 + i
      const source = agentSource(shape, row.worktreeId, index)
      sources.set(source.paneKey, source)
      verdicts[source.paneKey] = {
        listed: true,
        status: LIST_STATUS[index % LIST_STATUS.length]!,
        unread: index % 2 === 0,
        clearable: index % 3 === 0,
        sortAt: source.updatedAt,
        title: shape.title('Fix the Orca relay', index)
      }
    }
  })
  attachRuntimeWorktreeAgentRows({
    summaries,
    rowSources: sources,
    terminalTitleEvidenceByRow: new Map(),
    orchestrationByPaneKey: Object.fromEntries(
      [...sources.keys()].map((paneKey, i) => [
        paneKey,
        {
          taskTitle: shape.maybe(shape.title('Ship the Orca fix', i)),
          displayName: shape.maybe(shape.title('Orca worker', i + 1)),
          parentPaneKey: null
        }
      ])
    ),
    getSummary: (id) => summaries.get(id) ?? null,
    conversationName: (source) => shape.maybe(shape.title('Orca chat', source.updatedAt)),
    agentList: { publishedAt: NOW, verdicts }
  })
  return { worktrees: rows, totalCount: rows.length, truncated: false }
}

function bot(shape: Shape, index: number, folderWorkspaceId: string): Bot {
  return {
    id: `bot-${index}`,
    name: shape.title('Orca helper', index),
    hostId: 'local',
    folder: shape.path(`bot-${index}`),
    folderWorkspaceId,
    agent: index % 2 === 0 ? 'claude' : 'codex',
    avatar: null,
    paused: index === 2,
    permissionMode: 'ask',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    chatSessionId: null,
    linear: null,
    github: null,
    // A bot shared with this person (BAD-1987 shares): the phone draws who shared it.
    ...(index === 1
      ? {
          sharedFrom: {
            shareId: 'share-1',
            packageId: 'package-1',
            versionId: 'version-1',
            sharedBy: shape.maybe(shape.title('Orca owner', 3).slice(0, 200)),
            sharedAt: '2026-12-01T00:00:00.000Z'
          }
        }
      : {}),
    createdAt: NOW - index * MINUTE,
    updatedAt: NOW - index * MINUTE
  }
}

function item(shape: Shape, number: number): BotItem {
  const statuses = ['working', 'needs_you', 'planned', 'done', 'canceled', 'waiting'] as const
  const status = statuses[number % statuses.length]!
  return {
    uid: `uid-${number}`,
    number,
    owner: { botId: 'bot-0', name: shape.title('Orca helper', 0) },
    title: shape.title('Move the Orca settings', number),
    description: shape.maybe(shape.text('Pasted from the Orca app')),
    doneMeans: shape.maybe(shape.text('Blackfish builds')),
    status,
    chat: { id: 'chat-home', kind: 'home', title: shape.title('Home Chat', number) },
    madeBy: null,
    question:
      status === 'needs_you'
        ? { eventId: `q-${number}`, text: shape.text('Orca or Blackfish?') }
        : null,
    closeNote: status === 'done' ? shape.maybe(shape.text('Done in Orca')) : null,
    wait: null,
    links: [],
    version: 1,
    lastEventId: `e${number}`,
    othersLastEventId: `e${number}`,
    snoozedUntil: null,
    lastActivityAt: NOW - number * MINUTE,
    createdAt: NOW - number * MINUTE,
    updatedAt: NOW - number * MINUTE,
    closedAt: status === 'done' || status === 'canceled' ? NOW : null
  }
}

function dataSet(shape: Shape): PhoneHostDataSet {
  const ps = worktreePs(shape)
  const bots = [0, 1, 2].map((i) =>
    bot(shape, i, ps.worktrees[i % ps.worktrees.length]!.worktreeId)
  )
  const items = Array.from({ length: 12 }, (_, i) => item(shape, i + 1))
  const counts: BotItemsListRead['counts'] = {}
  for (const entry of items) {
    counts[entry.status] = (counts[entry.status] ?? 0) + 1
  }
  return {
    name: shape.name,
    host: {
      id: `host-${shape.name}`,
      name: shape.machine,
      endpoint:
        shape.name === 'windows' ? 'ws://192.0.2.10:6768' : `ws://${shape.name}.example.test:6768`,
      platform: shape.platform
    },
    replies: {
      'status.get': {
        runtimeId: `runtime-${shape.name}`,
        machineName: shape.machine,
        hostPlatform: shape.platform,
        appVersion: '1.4.314003',
        capabilities: [...RUNTIME_CAPABILITIES],
        protocolVersion: 3,
        minCompatibleMobileVersion: 1
      },
      'worktree.ps': ps,
      'bots.list': {
        bots,
        botsEnabled: true,
        hideBotCreatedWorkspaces: true,
        waits: { 'bot-0': [{ label: shape.title('Orca review', 3), by: NOW + MINUTE }] },
        needsYou: { 'bot-0': 2, 'bot-1': 0 }
      },
      'bots.items.owner.list': { items, counts, seenEventId: 'e1' }
    }
  }
}

export function phoneHostData(): PhoneHostData {
  return { format: PHONE_HOST_DATA_FORMAT, sets: SHAPES.map(dataSet) }
}
