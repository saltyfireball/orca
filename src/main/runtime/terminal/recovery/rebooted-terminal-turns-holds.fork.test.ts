// BAD-2080: Pause all and an agent guard's pause over upstream's recovery of terminal agents a host
// reboot cut. The real `recoverRestoredTerminals` and recovery on the real runtime, with the real
// switch, guard file and held note in a temporary data folder. Stood in for: the agent processes,
// the composer wait and the typing of the prompt, which a test cannot spawn.
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../../shared/app-lifecycle/app-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAppEnvironment: () => ({ getPath: () => paths.userData, onWillQuit: () => {} }),
  hasAppEnvironment: () => paths.userData !== ''
}))
vi.mock('../../../system/system-boot', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readSystemBootId: async () => 'boot-2'
}))

import type { EnrichedAgentHookEventPayload } from '../../../agent-hooks/server/rows/status-row-types'
import {
  resetForkAgentGuardHoldsForTests,
  setForkAgentGuardHeld
} from '../../../fork/agent-guards/agent-guards-holds'
import {
  agentGuardsPath,
  serializeAgentGuardRecords
} from '../../../fork/agent-guards/agent-guards-state'
import {
  forkPauseAllHeldRebootedTurns,
  forkRebootHoldsSaved,
  PAUSE_ALL_REBOOT_HOLDS_FILE_NAME,
  resetForkRebootHoldsForTests
} from '../../../fork/pause-all/pause-all-reboot-holds'
import {
  refreshForkPauseAll,
  resetForkPauseAllCacheForTests,
  writeForkPauseAll
} from '../../../fork/pause-all/pause-all-state'
import { recoverRestoredTerminals } from '../../../startup/pty-startup/reboot-recovery'
import { withBoundPane } from '../layout/bind-first-pane.test-fixture'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../layout/orca-runtime-layout-owner-start-fixture'

// A leaf id names one pane on the host, so each tab has its own.
const LEAVES: Record<string, string> = {
  one: '11111111-1111-4111-8111-111111111110',
  two: '22222222-2222-4222-8222-222222222220',
  guarded: '33333333-3333-4333-8333-333333333330',
  free: '44444444-4444-4444-8444-444444444440'
}
const paneKeyOf = (tabId: string) => `${tabId}:${LEAVES[tabId]}`
const setPauseAll = (engaged: boolean) => writeForkPauseAll(engaged, { by: 'cli' })

function cutRow(tabId: string, receivedAt = 1): EnrichedAgentHookEventPayload {
  return {
    paneKey: paneKeyOf(tabId),
    tabId,
    worktreeId: WORKTREE_ID,
    connectionId: null,
    receivedAt,
    stateStartedAt: receivedAt,
    restoredUnconfirmed: true,
    providerSession: { key: 'session_id', id: `session-${tabId}` },
    payload: { agentType: 'codex', state: 'working', prompt: 'review the parser' }
  }
}

/** One host whose terminals died in a reboot; `start` is one app start's recovery. */
function rebootedHost(tabIds: readonly string[]) {
  const { runtime, store, session, spawn } = setupLayoutOwnerRuntime()
  const resolved = { id: WORKTREE_ID, repoId: 'repo-1', path: '/workspace', connectionId: null }
  Object.assign(store, { getWorktreeMeta: () => undefined, getAllWorktreeMeta: () => ({}) })
  for (const tabId of tabIds) {
    const { paneKey, providerSession, payload } = cutRow(tabId)
    const bound = { worktreeId: WORKTREE_ID, tabId, leafId: LEAVES[tabId]!, ptyId: `old-${tabId}` }
    const next = withBoundPane(session(), bound)
    store.parts.sessionSnapshots.setWorkspaceSession({
      ...next,
      sleepingAgentSessionsByPaneKey: {
        ...next.sleepingAgentSessionsByPaneKey,
        [paneKey]: {
          paneKey,
          tabId,
          worktreeId: WORKTREE_ID,
          agent: 'codex',
          providerSession: providerSession!,
          prompt: payload.prompt,
          state: 'working',
          origin: 'live',
          updatedAt: 1,
          capturedAt: 1
        }
      }
    })
  }
  spawn.mockImplementation(async ({ tabId }) => ({
    id: `new-${tabId}`,
    incarnationId: `process-${tabId}`,
    resumeProviderSession: { key: 'session_id', id: `session-${tabId}` }
  }))
  const continued: (string | null)[] = []
  const hooks = { onReady: async (): Promise<void> => {} }
  const ready = async (handle: string) => {
    await hooks.onReady()
    return { handle, satisfied: true, condition: 'tui-idle', status: 'running', exitCode: null }
  }
  const { catalog, input, startupPrompts } = runtime.parts
  Object.assign(catalog, {
    resolveWorkspaceSelector: async () => resolved,
    getResolvedWorktreeMap: async () => new Map([[WORKTREE_ID, resolved]])
  })
  Object.assign(startupPrompts, { waitForFreshWorkerComposer: ready })
  Object.assign(input, {
    waitForTerminal: ready,
    sendTerminalAgentPrompt: async (handle: string) => {
      continued.push(runtime.parts.records.getTerminalPaneKey(handle))
      return { handle, accepted: true, bytesWritten: 1 }
    }
  })
  const settings = { nativeChatResumeWorkOnRestart: true }
  const recoveryStore = {
    getRepo: () => ({ connectionId: null }),
    getWorktreeMeta: () => undefined,
    getFolderWorkspace: () => undefined,
    getProjectGroups: () => [],
    getSettings: () => settings,
    getWorkspaceSession: () => ({})
  }
  const start = (
    cut: readonly EnrichedAgentHookEventPayload[],
    restored: readonly EnrichedAgentHookEventPayload[] = cut
  ) =>
    recoverRestoredTerminals(
      runtime,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the store reads the recovery makes.
      recoveryStore as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the calls to the hook server the recovery makes.
      {
        takeRebootedTurns: () => cut,
        listUnconfirmedRestoredStatuses: () => restored,
        reconcileEndedProcessForPaneKeys: () => []
      } as never,
      { probePtyLiveness: async (id: string) => id.startsWith('new-') }
    )
  return {
    start,
    settings,
    hooks,
    continued,
    spawned: () => spawn.mock.calls.map(([args]) => args.tabId)
  }
}

/** The app quits and starts again: what this process held in memory is gone, the files are not. */
async function restartApp(): Promise<void> {
  await forkRebootHoldsSaved()
  resetForkRebootHoldsForTests()
  resetForkAgentGuardHoldsForTests()
  resetForkPauseAllCacheForTests()
  await refreshForkPauseAll()
}

// ast-grep-ignore: test-no-real-time-wait -- time for a start that must not come; a slow machine can only hide one
const settled = () => new Promise((resolve) => setTimeout(resolve, 50))
const notePath = () => join(paths.userData, PAUSE_ALL_REBOOT_HOLDS_FILE_NAME)

beforeEach(() => {
  paths.userData = mkdtempSync(join(tmpdir(), 'reboot-holds-'))
  resetForkPauseAllCacheForTests()
  resetForkRebootHoldsForTests()
  resetForkAgentGuardHoldsForTests()
})
afterEach(async () => {
  await forkRebootHoldsSaved()
  resetForkRebootHoldsForTests()
  resetForkAgentGuardHoldsForTests()
  resetForkPauseAllCacheForTests()
  rmSync(paths.userData, { recursive: true, force: true })
  // The folder's name stays set: an empty one is this checkout's root, where a late write would land.
})

describe('a terminal turn a host reboot cut (BAD-2080)', () => {
  it('goes on at once when nothing holds it', async () => {
    const host = rebootedHost(['one'])
    await host.start([cutRow('one')])
    await vi.waitFor(() => expect(host.continued).toEqual([paneKeyOf('one')]))
    expect(host.spawned()).toEqual(['one'])
    expect(existsSync(notePath())).toBe(false)
  })

  it('waits under Pause all as a counted offer, and resume-all continues each pane once', async () => {
    await setPauseAll(true)
    const host = rebootedHost(['one', 'two'])
    await host.start([cutRow('one'), cutRow('two')])
    await vi.waitFor(() => expect(forkPauseAllHeldRebootedTurns()).toBe(2))
    await settled()
    expect(host.spawned()).toEqual([])
    await setPauseAll(false)
    await vi.waitFor(() => expect(host.continued).toHaveLength(2))
    await setPauseAll(true)
    await setPauseAll(false)
    await settled()
    expect(host.continued.sort()).toEqual([paneKeyOf('one'), paneKeyOf('two')])
    expect(host.spawned().sort()).toEqual(['one', 'two'])
    expect(forkPauseAllHeldRebootedTurns()).toBe(0)
    expect(existsSync(notePath())).toBe(false)
  })

  it('keeps the offer over restarts, with no prompt text on disk, and continues it once', async () => {
    await setPauseAll(true)
    const host = rebootedHost(['one'])
    await host.start([cutRow('one')])
    await vi.waitFor(() => expect(existsSync(notePath())).toBe(true))
    expect(readFileSync(notePath(), 'utf8')).not.toContain('review the parser')
    if (process.platform !== 'win32') {
      expect(statSync(notePath()).mode & 0o777).toBe(0o600)
    }
    // Still paused at the next start: the hook server hands a cut turn over only once.
    await restartApp()
    await host.start([])
    await vi.waitFor(() => expect(forkPauseAllHeldRebootedTurns()).toBe(1))
    await settled()
    expect(host.spawned()).toEqual([])
    // Released before the start after that.
    await setPauseAll(false)
    await vi.waitFor(() => expect(host.continued).toEqual([paneKeyOf('one')]))
    await restartApp()
    await host.start([])
    await settled()
    expect(host.continued).toEqual([paneKeyOf('one')])
  })

  it('leaves a held pane whose conversation moved on to its person', async () => {
    await setPauseAll(true)
    const host = rebootedHost(['one'])
    await host.start([cutRow('one')])
    await vi.waitFor(() => expect(existsSync(notePath())).toBe(true))
    await forkRebootHoldsSaved()
    await restartApp()
    const newer = cutRow('one', 2)
    newer.payload = { ...newer.payload, state: 'done' }
    await host.start([], [newer])
    await setPauseAll(false)
    await settled()
    expect(host.spawned()).toEqual([])
    expect(existsSync(notePath())).toBe(false)
  })

  it('types no prompt when the switch is engaged while the agent starts, and types it once later', async () => {
    const host = rebootedHost(['one'])
    host.hooks.onReady = async () => {
      host.hooks.onReady = async () => {}
      await setPauseAll(true)
    }
    await host.start([cutRow('one')])
    await vi.waitFor(() => expect(forkPauseAllHeldRebootedTurns()).toBe(1))
    expect(host.spawned()).toEqual(['one'])
    expect(host.continued).toEqual([])
    await setPauseAll(false)
    await vi.waitFor(() => expect(host.continued).toEqual([paneKeyOf('one')]))
    expect(host.spawned()).toEqual(['one'])
  })

  it("waits for a person when an agent guard paused the pane, before the guards' service runs too", async () => {
    writeFileSync(
      agentGuardsPath(paths.userData),
      serializeAgentGuardRecords(
        new Map([
          [
            paneKeyOf('guarded'),
            {
              kind: 'terminal' as const,
              agent: 'codex',
              title: 'review',
              worktreeId: WORKTREE_ID,
              paused: { reason: 'loop' as const, at: 1 },
              // ast-grep-ignore: test-no-wall-clock -- the guards' file drops old rows by the real clock
              at: Date.now()
            }
          ]
        ])
      )
    )
    const host = rebootedHost(['guarded', 'free'])
    await host.start([cutRow('guarded'), cutRow('free')])
    await vi.waitFor(() => expect(host.continued).toEqual([paneKeyOf('free')]))
    // The service starts and names the same pause; Pause all on and off changes nothing for it.
    setForkAgentGuardHeld([paneKeyOf('guarded')])
    await setPauseAll(true)
    expect(forkPauseAllHeldRebootedTurns()).toBe(0)
    await setPauseAll(false)
    await settled()
    expect(host.spawned()).toEqual(['free'])
    // A person resumes it.
    setForkAgentGuardHeld([])
    await vi.waitFor(() =>
      expect(host.continued).toEqual([paneKeyOf('free'), paneKeyOf('guarded')])
    )
  })
})
