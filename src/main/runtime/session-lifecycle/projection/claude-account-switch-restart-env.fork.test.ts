// BAD-1673: an interactive `claude --resume` from Claude Code 2.1.341 shows "This session belongs to
// another account" and sends nothing, unless CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1 is set. Orca's own
// terminal restarts after its own account switch set it: upstream's automatic pane move (the real
// AutomaticPaneMover) and the host's move of running Claude terminals (moveRunningClaudePanes), both
// through the real runtime's restartAgentPaneInPlace; the relaunch itself is the terminal service's,
// so it is recorded.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RuntimeAccountController } from '../../agent-session/environment/runtime-account-controller'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../construction/test-context/runtime-store-partial-fixture'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import { registerBoundPty } from '../../terminal/layout/bind-first-pane.test-fixture'
import { AutomaticPaneMover } from './automatic-pane-move'
import type { AutomaticSwitchTerminalAdapter } from '../../../providers/accounts/automatic-switch-adapter'

const WORKSPACE = 'folder:ws'
const TAB = 'tab-1'
const LEAF = '11111111-1111-4111-8111-111111111111'
const PTY = 'pty-claude'
const EMPTY_PROMPT = readFileSync(
  join(__dirname, '../../__fixtures__/claude-2-1-316-default-unlabelled-empty.txt'),
  'utf8'
)
const DIALOG_OFF = 'CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG'
const providerSession: AgentProviderSessionMetadata = {
  key: 'session_id',
  id: 'conversation',
  transcriptPath: '/home/user/.claude/projects/ws/conversation.jsonl'
}

let folder: string
const runtimes: OrcaRuntimeService[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) {
    runtime.parts.exits.onPtyExit(PTY, 0)
  }
  vi.restoreAllMocks()
  rmSync(folder, { recursive: true, force: true })
})

type Launch = { command: string; env?: Record<string, string> }
type CreateTerminal = (
  worktreeId: string,
  active: boolean,
  origin: unknown,
  launch: Launch
) => Promise<unknown>

/** One local terminal running a Claude conversation; `launches` records each relaunch. */
async function runtimeWithClaudeTerminal() {
  folder = mkdtempSync(join(tmpdir(), 'orca-claude-switch-env-'))
  let session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [WORKSPACE]: [
        {
          id: TAB,
          ptyId: PTY,
          worktreeId: WORKSPACE,
          title: 'claude',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    terminalLayoutsByTabId: {
      [TAB]: {
        root: { type: 'leaf', leafId: LEAF },
        activeLeafId: LEAF,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF]: PTY }
      }
    },
    sleepingAgentSessionsByPaneKey: {
      [`${TAB}:${LEAF}`]: {
        paneKey: `${TAB}:${LEAF}`,
        tabId: TAB,
        worktreeId: WORKSPACE,
        agent: 'claude',
        providerSession,
        prompt: '',
        state: 'working',
        capturedAt: 1,
        updatedAt: 1
      }
    }
  }
  const workspace = storeFolderWorkspace({ id: 'ws', projectGroupId: 'group', folderPath: folder })
  const store = withDurableRuntimeStore(
    partialRuntimeStore({
      getProjectGroups: () => [],
      getProjects: () => [],
      getFolderWorkspaces: () => [workspace],
      getFolderWorkspace: () => workspace,
      getWorkspaceSession: () => session,
      parts: {
        sessionSnapshots: {
          setWorkspaceSession: (next: WorkspaceSessionState) => {
            session = next
          }
        }
      }
    })
  )
  const runtime = new OrcaRuntimeService(store)
  runtimes.push(runtime)
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    stopAndWait: async () => true,
    getForegroundProcess: async () => 'claude',
    // v1.4.323: a host move leaves a terminal whose prompt it can't read as empty.
    serializeProviderBuffer: async () => ({
      data: EMPTY_PROMPT,
      cols: 100,
      rows: 30,
      seq: 1,
      source: 'headless'
    }),
    getSize: () => ({ cols: 100, rows: 30 })
  })
  const launches: Launch[] = []
  const relaunch: { createRuntimeOwnedMobileSessionTerminal: CreateTerminal } =
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the protected method exists on every runtime; the spy replaces it.
    runtime.parts.mobileTerminals as unknown as {
      createRuntimeOwnedMobileSessionTerminal: CreateTerminal
    }
  vi.spyOn(relaunch, 'createRuntimeOwnedMobileSessionTerminal').mockImplementation(
    async (_worktreeId, _active, _origin, launch) => {
      launches.push(launch)
      registerBoundPty(runtime, `${PTY}-next`, WORKSPACE, null, { tabId: TAB, leafId: LEAF })
      return { tab: { status: 'ready', ptyId: `${PTY}-next` } }
    }
  )
  await runtime.parts.graph.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, { tabs: [], leaves: [] })
  registerBoundPty(runtime, PTY, WORKSPACE, null, { tabId: TAB, leafId: LEAF })
  return { runtime, launches }
}

it('restarts a Claude terminal moved by automatic account switching with the dialog variable', async () => {
  const { runtime, launches } = await runtimeWithClaudeTerminal()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the PTY record is the runtime's own.
  const pty = runtime.parts.records.ptysById.get(PTY)!
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: (...args) => runtime.parts.restarts.restartAgentPaneInPlace(...args)
  })
  const terminal: AutomaticSwitchTerminalAdapter = {
    agents: ['claude'],
    resumes: true,
    hostAccount: () => 'acc-b',
    panes: async () => [],
    paneAccount: () => 'acc-a'
  }
  const moved = await mover.movePane('claude', terminal, {
    agent: 'claude',
    pty,
    paneKey: `${TAB}:${LEAF}`,
    session: providerSession
  })
  expect(moved).toMatchObject({ moved: true })
  expect(launches).toHaveLength(1)
  expect(launches[0]!.command).toContain('conversation')
  expect(launches[0]!.env?.[DIALOG_OFF]).toBe('1')
})

it('restarts a running Claude terminal the host moves after its account switch with the dialog variable', async () => {
  const { runtime, launches } = await runtimeWithClaudeTerminal()
  const before = { accounts: [], activeAccountId: null }
  const after = { accounts: [], activeAccountId: 'next' }
  const snapshot = vi.spyOn(RuntimeAccountController.prototype, 'getClaudeAccountsSnapshot')
  snapshot.mockReturnValue(after)

  const summary = await runtime.parts.usageLimits.moveRunningClaudePanes({
    target: { runtime: 'host' },
    before: { state: before, accountId: null },
    after: { state: after, accountId: 'next' },
    runningSessions: 'restart'
  })

  expect(summary).toEqual({ restarting: 1, notMoved: 0 })
  await vi.waitFor(() => expect(launches).toHaveLength(1))
  expect(launches[0]!.env?.[DIALOG_OFF]).toBe('1')
})

it('leaves a restart with no account switch, as a person starts it, without the variable', async () => {
  const { runtime, launches } = await runtimeWithClaudeTerminal()
  const result = await runtime.parts.restarts.restartAgentPaneInPlace(PTY, {
    agent: 'claude',
    providerSession
  })
  expect(result).toEqual({ ok: true, ptyId: `${PTY}-next` })
  expect(launches[0]!.env?.[DIALOG_OFF]).toBeUndefined()
})
