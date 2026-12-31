// BAD-2132: an Antigravity terminal stopped at a usage limit, after a person switched accounts with
// Restart (BAD-2108). Runs the runtime's own account move, LimitedAgyTerminalMove, pane mover and
// Antigravity adapter over a fake PTY; the relaunch itself is recorded.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../shared/app-lifecycle/app-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAppEnvironment: () => ({
    getPath: () => paths.userData,
    getAppPath: () => paths.userData,
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }),
  hasAppEnvironment: () => paths.userData !== ''
}))

import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { AGY_HOST_SELECTION } from '../../antigravity/accounts/agy-account-selection'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { withDurableRuntimeStore } from '../../runtime/construction/test-context/runtime-durable-store-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { registerBoundPty } from '../../runtime/terminal/layout/bind-first-pane.test-fixture'
import { makeRow } from '../../runtime/terminal/recovery/terminal-usage-limit.test-fixture'
import { setForkAgentGuardHeld } from '../agent-guards/agent-guards-holds'
import {
  forkPauseAllHeldAccountSwitchRestarts,
  resetForkPauseAllAccountSwitchRestartsForTests
} from '../pause-all/pause-all-account-switch-restart'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from '../pause-all/pause-all-state'
import { resetForkAccountSwitchStreaksForTests } from './account-switch-restart'

const WORKSPACE = 'folder:ws'
const PANES = [1, 2].map((n) => ({
  tabId: `tab-${n}`,
  leafId: `${n}1111111-1111-4111-8111-111111111111`,
  ptyId: `pty-agy-${n}`,
  conversation: `conv-${n}`
}))
type Pane = (typeof PANES)[number]
const keyOf = ({ tabId, leafId }: Pane) => `${tabId}:${leafId}`

type CreateTerminal = (
  worktreeId: string,
  active: boolean,
  origin: unknown,
  launch: { identity: { tabId: string; leafId: string } }
) => Promise<unknown>

const runtimes: OrcaRuntimeService[] = []

beforeEach(() => {
  paths.userData = mkdtempSync(join(tmpdir(), 'orca-agy-left-behind-'))
  resetForkPauseAllCacheForTests()
  resetForkPauseAllAccountSwitchRestartsForTests()
  resetForkAccountSwitchStreaksForTests()
  setForkAgentGuardHeld([])
})

afterEach(() => {
  for (const runtime of runtimes.splice(0)) {
    PANES.forEach(({ ptyId }) => runtime.parts.exits.onPtyExit(ptyId, 0))
  }
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  vi.restoreAllMocks()
  resetForkPauseAllCacheForTests()
  resetForkPauseAllAccountSwitchRestartsForTests()
  setForkAgentGuardHeld([])
  rmSync(paths.userData, { recursive: true, force: true })
  // The folder's name stays set: an empty one is this checkout's root, where a late write would land.
})

/** Agy terminals of account `prev`, each stopped at its usage limit. `onStop` runs as one stops. */
async function limitedTerminals(panes: readonly Pane[], onStop?: () => Promise<unknown>) {
  let session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [WORKSPACE]: panes.map(({ tabId, ptyId }, sortOrder) => ({
        id: tabId,
        ptyId,
        worktreeId: WORKSPACE,
        title: 'agy',
        customTitle: null,
        color: null,
        sortOrder,
        createdAt: 1
      }))
    },
    terminalLayoutsByTabId: Object.fromEntries(
      panes.map(({ tabId, leafId, ptyId }) => [
        tabId,
        {
          root: { type: 'leaf' as const, leafId },
          activeLeafId: leafId,
          expandedLeafId: null,
          ptyIdsByLeafId: { [leafId]: ptyId }
        }
      ])
    )
  }
  const workspace = storeFolderWorkspace({
    id: 'ws',
    projectGroupId: 'group',
    folderPath: paths.userData
  })
  const runtime = new OrcaRuntimeService(
    withDurableRuntimeStore(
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
        },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the switch reads only its own settings.
        getSettings: () => ({ automaticAccountSwitching: true }) as GlobalSettings
      })
    )
  )
  runtimes.push(runtime)
  const stopped: string[] = []
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    stopAndWait: async (ptyId: string) => {
      stopped.push(ptyId)
      await onStop?.()
      return true
    },
    getForegroundProcess: async () => 'agy',
    getSize: () => null
  })
  const relaunch: { createRuntimeOwnedMobileSessionTerminal: CreateTerminal } =
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the protected method exists on every runtime; the spy replaces it.
    runtime.parts.mobileTerminals as unknown as {
      createRuntimeOwnedMobileSessionTerminal: CreateTerminal
    }
  vi.spyOn(relaunch, 'createRuntimeOwnedMobileSessionTerminal').mockImplementation(
    async (_workspace, _active, _origin, { identity }) => {
      const ptyId = `${stopped.at(-1)}-next`
      registerBoundPty(runtime, ptyId, WORKSPACE, null, identity)
      return { tab: { status: 'ready', ptyId } }
    }
  )
  vi.spyOn(runtime.parts.agents.agentTransitions, 'phaseOf').mockReturnValue('done')
  vi.spyOn(runtime.parts.agents, 'getAgentStatusRowsForPane').mockImplementation((paneKey) =>
    panes
      .filter((pane) => keyOf(pane) === paneKey)
      .map(({ conversation }) =>
        makeRow({
          paneKey,
          agentType: 'antigravity',
          providerSession: { key: 'conversation_id', id: conversation },
          mainAgent: {
            state: 'done',
            outcome: 'failure',
            stateStartedAt: 1,
            failure: { error: 'error', message: 'Individual quota reached. Resets in 2h30m0s.' }
          }
        })
      )
  )
  await runtime.parts.graph.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, { tabs: [], leaves: [] })
  for (const { ptyId, tabId, leafId, conversation } of panes) {
    registerBoundPty(runtime, ptyId, WORKSPACE, null, { tabId, leafId })
    runtime.parts.records.ptysById.get(ptyId)!.launchAgent = 'antigravity'
    runtime.parts.usageLimits.noteAntigravityTerminalLaunched(ptyId, 'prev', conversation)
  }
  const moves = runtime.parts.usageLimits.antigravityPaneMoves
  /** Every restart the switch planned has been tried. */
  const settled = async () => {
    await new Promise((resolve) => setImmediate(resolve))
    await moves.plans
    await moves['restartQueue']
  }
  const restarts = vi.spyOn(runtime.parts.restarts, 'restartAgentPaneInPlace')
  const { adapters, paneMover } = runtime.parts.usageLimits.getAutomaticSwitchRuntime()
  const terminal = adapters.get('antigravity')!.terminal!
  return {
    stopped,
    restarts,
    /** A person picks `next` with Restart; `recover` is limit recovery's turn before the rest. */
    async switchAccount(recover: () => Promise<unknown>) {
      AGY_HOST_SELECTION.note({ selectedAccountId: 'next', accounts: [] })
      const recovery = Promise.withResolvers<void>()
      await runtime.parts.usageLimits.onAntigravityAccountSwitched({
        from: 'prev',
        to: 'next',
        runningSessions: 'restart',
        recoverLimited: { terminal, done: recovery.promise }
      })
      await recover()
      recovery.resolve()
      await settled()
    },
    /** What limit recovery calls for one stopped terminal. */
    recoverPane: (pane: Pane) =>
      paneMover.movePane('antigravity', terminal, terminal.paneForKey!(keyOf(pane))!, {
        target: 'next',
        selected: true
      })
  }
}

const leftBehind = async () => {}
const [ONE, TWO] = [PANES[0]!, PANES[1]!]

it('restarts a terminal limit recovery left behind', async () => {
  const { stopped, switchAccount } = await limitedTerminals([ONE])
  await switchAccount(leftBehind)
  expect(stopped).toEqual([ONE.ptyId])
})

it('does not restart it under Pause all', async () => {
  const { stopped, switchAccount } = await limitedTerminals([ONE])
  await writeForkPauseAll(true, { by: 'cli' })
  await switchAccount(leftBehind)
  expect(stopped).toEqual([])
})

it('does not restart the one an agent guard holds, and restarts the other', async () => {
  const { stopped, switchAccount } = await limitedTerminals([ONE, TWO])
  setForkAgentGuardHeld([keyOf(ONE)])
  await switchAccount(leftBehind)
  expect(stopped).toEqual([TWO.ptyId])
})

it('restarts no further terminal once Pause all is engaged while one stops', async () => {
  const { stopped, switchAccount } = await limitedTerminals([ONE, TWO], () =>
    writeForkPauseAll(true, { by: 'cli' })
  )
  await switchAccount(leftBehind)
  expect(stopped).toEqual([ONE.ptyId])
})

it("goes through the fork's gate in limit recovery, and resume-all restarts the pane once", async () => {
  const { stopped, restarts, switchAccount, recoverPane } = await limitedTerminals([ONE])
  await writeForkPauseAll(true, { by: 'cli' })
  await switchAccount(async () =>
    expect(await recoverPane(ONE)).toEqual({ moved: false, reason: 'disabled' })
  )
  expect(stopped).toEqual([])
  expect(forkPauseAllHeldAccountSwitchRestarts()).toBe(1)

  await writeForkPauseAll(false, { by: 'cli' })
  await vi.waitFor(() => expect(restarts).toHaveBeenCalled())
  await Promise.all(restarts.mock.results.map(({ value }) => value))
  expect(stopped).toEqual([ONE.ptyId])
})

it('does not restart again a pane limit recovery moved', async () => {
  const { stopped, switchAccount, recoverPane } = await limitedTerminals([ONE])
  await switchAccount(async () => expect(await recoverPane(ONE)).toMatchObject({ moved: true }))
  expect(stopped).toEqual([ONE.ptyId])
})
