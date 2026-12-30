// BAD-2244: after a terminal is dragged to another workspace, its turns were checkpointed in the new
// workspace's folder and its commands judged from there. Moves go through the real layout command,
// checkpoints and the guard through their live wiring, over real git.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getDefaultUIState, getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { Repo } from '#shared/repository/repo-types'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import type { EnrichedAgentHookEventPayload } from '../../agent-hooks/server/rows/status-row-types'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { commitLayoutCommand } from '../../persistence/terminal-topology/command-application/layout-command-commit'
import {
  addTerminal,
  leaf
} from '../../persistence/terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import type { TerminalTopologyCommitContext } from '../../persistence/terminal-topology/terminal-topology-commit'
import { forkChatGuardOptions } from '../command-guards/command-guards-native-chat'
import {
  forkCommandGuardAnswer,
  startForkCommandGuards
} from '../command-guards/command-guards-live'
import { createLostWorkSandbox, type LostWorkSandbox } from '../lost-work/lost-work.test-fixture'
import {
  forkTurnCheckpointService,
  installForkTurnCheckpoints,
  startForkTurnCheckpoints
} from '../turn-checkpoints/turn-checkpoint-live'
import { installForkWorkspaceFolders } from '../workspace-folder/workspace-folder-path'

type Row = { paneKey: string; worktreeId?: string; state: string; agentType?: string }
type Live = {
  listener: ((event: EnrichedAgentHookEventPayload) => void) | null
  rows: unknown[]
  dataRoot: string
  chats: Record<string, unknown>
}
const live = vi.hoisted((): Live => ({ listener: null, rows: [], dataRoot: '', chats: {} }))
vi.mock('../../agent-hooks/server/agent-hook-server', () => ({
  agentHookServer: {
    getStatusSnapshot: () => live.rows,
    subscribeEnrichedStatus: (listener: (event: EnrichedAgentHookEventPayload) => void) => {
      live.listener = listener
      return () => undefined
    }
  }
}))
vi.mock('../../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => live.dataRoot
}))
vi.mock('../../runtime/agent-session/records/agent-session-record-store-slot', async (actual) => ({
  ...(await actual<object>()),
  peekOpenedAgentSessionRecordStore: () => ({ getRecord: (id: string) => live.chats[id] ?? null })
}))

const LEAF = leaf(1)
const PANE = `t1:${LEAF}`
let sandbox: LostWorkSandbox
let caseNo = 0
/** The main checkout of project one, a feature worktree of it, and project two. */
let main: string
let feature: string
let other: string
let ids: { main: string; feature: string; other: string }
let known: Record<string, object>
let settings: Record<string, unknown>
let state: TerminalTopologyCommitContext['state']
const savedEnv: Record<string, string | undefined> = {}

beforeAll(async () => {
  sandbox = await createLostWorkSandbox()
  live.dataRoot = join(sandbox.root, 'data')
  for (const [name, value] of [
    ['GIT_CONFIG_GLOBAL', sandbox.emptyConfig],
    ['GIT_CONFIG_NOSYSTEM', '1']
  ]) {
    savedEnv[name] = process.env[name]
    process.env[name] = value
  }
  const store = {
    getSettings: () => settings,
    getRepos: (): Repo[] => [
      { id: 'one', path: main, displayName: 'one', badgeColor: '', addedAt: 0 },
      { id: 'two', path: other, displayName: 'two', badgeColor: '', addedAt: 0 }
    ],
    getAllWorktreeMetaForHost: () => known,
    getWorkspaceSession: () => state.workspaceSession
  }
  installForkTurnCheckpoints(store)
  installForkWorkspaceFolders({ parts: { host: { requireStore: () => store } } })
  startForkCommandGuards({ parts: { host: { requireStore: () => store } } })
  startForkTurnCheckpoints()
})

afterAll(async () => {
  installForkWorkspaceFolders(null)
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) {
      delete process.env[name]
    } else {
      process.env[name] = value
    }
  }
  await sandbox.dispose()
})

beforeEach(async () => {
  const root = join(sandbox.root, `case-${++caseNo}`)
  main = join(root, 'main')
  feature = join(root, 'feature')
  other = join(root, 'other')
  ids = { main: `one::${main}`, feature: `one::${feature}`, other: `two::${other}` }
  known = { [ids.feature]: {} }
  // The sandbox is in the temp folder.
  settings = { forkCommandGuardAllowTempDeletes: false }
  live.rows = []
  live.chats = {}
  for (const [folder, branch] of [
    [main, 'main'],
    [feature, 'feature'],
    [other, 'topic']
  ]) {
    await mkdir(folder, { recursive: true })
    await sandbox.run(folder, 'init', '-q', '-b', branch)
    await writeFile(join(folder, 'notes.txt'), 'one\n')
  }
  state = {
    workspaceSession: getDefaultWorkspaceSession(),
    workspaceSessionsByHostId: {},
    ui: getDefaultUIState(),
    sshRemotePtyLeases: []
  }
})
afterEach(() => setStructuredAgentSessionHost(null))

function openTerminal(workspaceId: string): void {
  const session = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {}
  }
  addTerminal(session, workspaceId, 't1', [LEAF])
  session.terminalLayoutsByTabId.t1!.ptyIdsByLeafId = { [LEAF]: `${workspaceId}@@aaaaaaaa` }
  state.workspaceSession = session
}

/** The drag, as `TabWorkspaceMoves` sends it: with the folder a restart opens in. */
function drag(from: string, to: string): void {
  const moved = commitLayoutCommand(
    [LOCAL_EXECUTION_HOST_ID],
    {
      type: 'moveTabToWorkspace',
      workspace: from,
      toWorkspace: to,
      tabs: [{ tabId: 't1', newTabId: 't1', newEntityId: 't1', startupCwd: from.split('::')[1] }]
    },
    {
      state,
      hostIds: () => [LOCAL_EXECUTION_HOST_ID],
      getSession: () => state.workspaceSession,
      markDirty: () => {}
    }
  )
  expect(moved.value).toMatchObject({ ok: true })
}

/** The daemon starts the pane's terminal again, in the workspace that shows it. */
function restart(workspaceId: string): void {
  state.workspaceSession.terminalLayoutsByTabId.t1!.ptyIdsByLeafId = {
    [LEAF]: `${workspaceId}@@bbbbbbbb`
  }
}

const service = () => forkTurnCheckpointService()!
const kinds = async (folder: string) =>
  (await service().list(folder)).checkpoints.map((item) => item.kind)

async function turn(paneKey: string, worktreeId: string, edited: string): Promise<void> {
  const emit = (agentState: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed reads these fields only.
    live.listener?.({
      paneKey,
      worktreeId,
      connectionId: null,
      payload: { state: agentState, agentType: 'claude', prompt: 'tidy the notes' },
      receivedAt: 1_000,
      stateStartedAt: 1_000
    } as unknown as EnrichedAgentHookEventPayload)
  const settle = () => Promise.all([main, feature, other].map((folder) => service().list(folder)))
  emit('working')
  await settle()
  await writeFile(join(edited, 'notes.txt'), 'two\n')
  emit('done')
  await settle()
}

const ask = (command: string, worktreeId: string) =>
  forkCommandGuardAnswer(
    'claude',
    { payload: { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } } },
    { paneKey: PANE, worktreeId, hookEventName: 'PreToolUse' },
    true
  )

describe('turn checkpoints of a moved terminal agent', () => {
  it('are taken in the folder it works in, and none in the workspace that shows it', async () => {
    openTerminal(ids.main)
    drag(ids.main, ids.feature)
    await turn(PANE, ids.feature, main)
    expect(await kinds(main)).toEqual(['turn', 'baseline'])
    expect(await kinds(feature)).toEqual([])
  })

  it('refuse a restore in that folder while it is busy, and allow one in the other', async () => {
    openTerminal(ids.main)
    await turn(PANE, ids.main, main)
    drag(ids.main, ids.feature)
    await turn(`t9:${leaf(9)}`, ids.feature, feature)
    live.rows = [{ paneKey: PANE, worktreeId: ids.feature, state: 'working' } satisfies Row]
    const oldest = async (folder: string) => (await service().list(folder)).checkpoints.at(-1)!.id
    await expect(service().restore(main, await oldest(main))).rejects.toThrow(/working in/)
    expect(await readFile(join(main, 'notes.txt'), 'utf8')).toBe('two\n')
    await service().restore(feature, await oldest(feature))
    expect(await readFile(join(feature, 'notes.txt'), 'utf8')).toBe('one\n')
  })

  it('follow a moved chat by the folder it was launched in', async () => {
    live.chats.c1 = {
      launchDirectory: main,
      location: { executionHostId: LOCAL_EXECUTION_HOST_ID, workspaceId: ids.feature }
    }
    await turn(chatPaneKey('c1'), ids.feature, main)
    expect(await kinds(main)).toEqual(['turn', 'baseline'])
    expect(await kinds(feature)).toEqual([])
  })
})

describe('the command guard and a moved terminal agent', () => {
  it('refuses a history rewrite in the main checkout, filed under a feature branch', async () => {
    openTerminal(ids.main)
    drag(ids.main, ids.feature)
    for (const command of ['git commit --amend --no-edit', 'git reset --hard HEAD~1']) {
      expect(await ask(command, ids.feature)).toContain('default-branch-rewrite')
    }
    expect(await ask(`rm -rf ${main}/build`, ids.feature)).toBeNull()
    expect(await ask(`rm -rf ${feature}/build`, ids.feature)).toContain('delete-outside-workspace')
  })

  it('holds after a restart, and after a second move', async () => {
    openTerminal(ids.main)
    drag(ids.main, ids.feature)
    restart(ids.feature)
    expect(await ask('git commit --amend', ids.feature)).toContain('default-branch-rewrite')
    drag(ids.feature, ids.other)
    expect(await ask('git commit --amend', ids.other)).toContain('default-branch-rewrite')
    drag(ids.other, ids.main)
    expect(await ask(`rm -rf ${main}/build`, ids.main)).toBeNull()
  })

  it("uses the allow list of the folder's own project", async () => {
    openTerminal(ids.main)
    drag(ids.main, ids.other)
    settings = { forkCommandGuardProjectRules: { two: 'default-branch-rewrite' } }
    expect(await ask('git commit --amend', ids.other)).toContain('default-branch-rewrite')
    settings = { forkCommandGuardProjectRules: { one: 'default-branch-rewrite' } }
    expect(await ask('git commit --amend', ids.other)).toBeNull()
  })

  it('uses it for a native chat too', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard reads the filed workspace only.
    setStructuredAgentSessionHost({
      loadedSessionIds: () => ['c1'],
      deps: {
        store: { getRecord: () => ({ provider: 'claude', location: { workspaceId: ids.other } }) }
      }
    } as unknown as StructuredAgentSessionHost)
    const hook = forkChatGuardOptions<Pick<Options, 'hooks'>>({}, 'c1', main).hooks!.PreToolUse![0]!
      .hooks[0]!
    const chatAsk = () =>
      hook(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the callback reads these fields only.
        {
          hook_event_name: 'PreToolUse',
          tool_name: 'Bash',
          tool_input: { command: 'git commit --amend' }
        } as unknown as Parameters<typeof hook>[0],
        'use-1',
        { signal: new AbortController().signal }
      )
    settings = { forkCommandGuardProjectRules: { two: 'default-branch-rewrite' } }
    expect(JSON.stringify(await chatAsk())).toContain('default-branch-rewrite')
    settings = { forkCommandGuardProjectRules: { one: 'default-branch-rewrite' } }
    expect(await chatAsk()).toEqual({})
  })

  it('leaves an agent that was never moved as it was, one opened in another folder included', async () => {
    openTerminal(ids.feature)
    expect(await ask('git commit --amend', ids.feature)).toBeNull()
    state.workspaceSession.tabsByWorktree[ids.feature]![0]!.startupCwd = main
    expect(await ask('git commit --amend', ids.feature)).toBeNull()
    await turn(PANE, ids.feature, feature)
    expect(await kinds(feature)).toEqual(['turn', 'baseline'])
  })

  it('falls back to the workspace that shows it once the old one was removed', async () => {
    openTerminal(ids.feature)
    drag(ids.feature, ids.main)
    expect(await ask(`rm -rf ${main}/build`, ids.main)).toContain('delete-outside-workspace')
    known = {}
    expect(await ask(`rm -rf ${main}/build`, ids.main)).toBeNull()
  })
})
