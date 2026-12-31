// BAD-1670: the fork's holds in front of upstream's automatic pane move. The real usage-limit
// trigger (TerminalUsageLimit), the real AutomaticPaneMover, the real Claude terminal adapter, the
// real Pause all switch in a temporary data folder and the fork's gate as the host wires it. A
// Claude terminal agent that ends on a usage limit with automatic account switching on is not
// restarted while Pause all is engaged, is restarted once at resume-all (or left for the owner),
// is never restarted onto a paused account or while an agent guard holds it, and gets the continue
// prompt only while its streak is under forkLimitResumeMaxTries.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../../shared/app-lifecycle/app-environment', async (importOriginal) => ({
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

import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import { setForkAgentGuardHeld } from '../../../fork/agent-guards/agent-guards-holds'
import { resetForkAccountSwitchStreaksForTests } from '../../../fork/limit-resume/account-switch-restart'
import { forkPaneMover } from '../../../fork/limit-resume/structured-agent-host-hooks'
import {
  forkPauseAllHeldAccountSwitchRestarts,
  resetForkPauseAllAccountSwitchRestartsForTests
} from '../../../fork/pause-all/pause-all-account-switch-restart'
import {
  resetForkPauseAllCacheForTests,
  writeForkPauseAll
} from '../../../fork/pause-all/pause-all-state'
import type {
  AutomaticAccountSwitchCut,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { TerminalUsageLimit } from '../../terminal/recovery/terminal-usage-limit'
import {
  createClaudeAutomaticTerminalAdapter,
  type AutomaticTerminalRuntime
} from './automatic-terminal-adapters'

const NOW = Date.UTC(2026, 11, 8, 18, 0, 0)
const PANE_KEY = 'tab-1:leaf-1'

const makePty = (ptyId: string): RuntimePtyWorktreeRecord =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal PTY record fixture
  ({
    ptyId,
    worktreeId: 'wt-1',
    cwd: '/tmp/wt-1',
    connectionId: null,
    connected: true
  }) as unknown as RuntimePtyWorktreeRecord

let stateStartedAt = NOW - 1000
const limitRow = (limited = true): AgentStatusIpcPayload =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal hook status payload fixture
  ({
    agentType: 'claude',
    state: 'done',
    paneKey: PANE_KEY,
    connectionId: null,
    receivedAt: NOW,
    stateStartedAt,
    mainAgent: {
      state: 'done',
      stateStartedAt,
      ...(limited
        ? { failure: { error: 'rate_limit', message: "You've hit your limit · resets 8pm (UTC)" } }
        : {})
    }
  }) as AgentStatusIpcPayload

const turnEnd = (): AgentPaneChange => ({
  kind: 'moved',
  paneKey: PANE_KEY,
  workspace: { worktreeId: 'wt-1', sshHostId: null },
  from: 'working',
  to: 'done',
  at: NOW,
  transition: 'errored'
})

const flush = async () => {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve()
  }
}

let settings: Record<string, unknown> = {}

/** One Claude terminal agent on account A; the switch moves the host to B, then C, and so on. */
function harness() {
  const accounts = ['acc-a', 'acc-b', 'acc-c', 'acc-d']
  let hostAccount = accounts[0]!
  let row = limitRow()
  let pty = makePty('pty-1')
  let paneAccount: string | null | undefined = hostAccount
  const session = { key: 'session_id' as const, id: 'sess-1', transcriptPath: '/tmp/a/x.jsonl' }
  const pane = (): AutomaticSwitchTerminalPane => ({
    agent: 'claude',
    pty,
    paneKey: PANE_KEY,
    session
  })
  const restarted: { ptyId: string; followupPrompt?: string }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the Claude adapter reads only these
  const runtime = {
    ptysById: new Map(),
    ptyController: () => null,
    restartedClaudePanes: new Map(),
    getClaudeSelectionEpoch: () => 1,
    agyTerminalNotes: new Map(),
    handleByPtyId: new Map(),
    claudeAgentTeams: { holdsHandle: () => false },
    accounts: {
      getClaudeAccountsSnapshot: () => ({
        accounts: [],
        activeAccountId: hostAccount,
        systemDefaultDir: '/tmp/sys',
        accountDirs: Object.fromEntries(accounts.map((id) => [id, `/tmp/${id}`]))
      })
    },
    store: () => ({ getSettings: () => ({ activeClaudeManagedAccountId: hostAccount }) }),
    isReattachedPty: () => false,
    getPtyRecordForPaneKey: () => pty,
    paneOfPty: () => ({ paneKey: PANE_KEY }),
    listClaudePanes: () => [{ pty, session }],
    snapshotAgyHostPtys: () => [],
    claudePaneOf: () => ({ pty, session }),
    getAgentStatusRowsForPane: () => [row],
    agyTerminalOf: () => null
  } as unknown as AutomaticTerminalRuntime
  // BAD-2132: made as the runtime makes it, so a mover left without the fork's gate fails here.
  const mover = forkPaneMover(
    () => settings,
    { composerHoldsUnsentText: () => false, readUnsentText: async () => false },
    () => null,
    {
      isSwitchingEnabled: () => true,
      continuesAfterUsageLimit: () => true,
      phaseOf: () => 'done',
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: async (ptyId, s, stillCurrent) => {
        if (!(await stillCurrent())) {
          return { ok: false, reason: 'busy' }
        }
        restarted.push({ ptyId, followupPrompt: s.followupPrompt })
        pty = makePty(`${ptyId}+`)
        return { ok: true, ptyId: pty.ptyId }
      }
    }
  )
  const terminal = {
    ...createClaudeAutomaticTerminalAdapter(runtime),
    panes: async () => [pane()],
    paneForKey: (key: string) => (key === PANE_KEY ? pane() : null),
    paneAccount: () => paneAccount,
    hostAccount: () => hostAccount,
    paneStillMoves: () => true,
    noteRestarted: (_ptyId: string, next: string | null | undefined) => {
      paneAccount = next
    }
  }
  const adapters = new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
    [
      'claude',
      {
        provider: 'claude',
        label: 'Claude',
        after: () => 0,
        idle: () => true,
        stateKey: () => 'k',
        terminal,
        switch: async (req: { cuts: readonly AutomaticAccountSwitchCut[] }) => {
          // The trigger moves the pane itself once the switch lands (v1.4.313).
          hostAccount = accounts[accounts.indexOf(hostAccount) + 1]!
          return { ...req.cuts[0]!, movedTo: hostAccount }
        }
      }
    ]
  ])
  const trigger = new TerminalUsageLimit({
    isSwitchingEnabled: () => true,
    adapters: () => adapters,
    paneMover: () => mover,
    hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
    readHookRow: () => row,
    phaseOf: () => 'done',
    readCooldowns: () => ({ 'acc-a': NOW + 3600_000 }),
    now: () => NOW
  })
  return {
    restarted,
    host: () => hostAccount,
    /** The agent's turn ends, on a limit or not (each a new turn). */
    async endTurn(limited = true) {
      stateStartedAt += 1
      row = limitRow(limited)
      trigger.observe(turnEnd())
      await trigger.awaitLimitSwitch(PANE_KEY, stateStartedAt)
      await flush()
    },
    async settle() {
      await flush()
      await flush()
    }
  }
}

beforeEach(() => {
  paths.userData = mkdtempSync(join(tmpdir(), 'orca-pane-move-holds-'))
  resetForkPauseAllCacheForTests()
  resetForkPauseAllAccountSwitchRestartsForTests()
  resetForkAccountSwitchStreaksForTests()
  setForkAgentGuardHeld([])
  settings = {}
  stateStartedAt = NOW - 1000
})

afterEach(() => {
  resetForkPauseAllCacheForTests()
  resetForkPauseAllAccountSwitchRestartsForTests()
  setForkAgentGuardHeld([])
  rmSync(paths.userData, { recursive: true, force: true })
  // The folder's name stays set: an empty one is this checkout's root, where a late write would land.
})

describe('automatic account-switch restart (BAD-1670)', () => {
  it('restarts on the next account with the continue prompt when nothing holds it, as upstream does', async () => {
    const h = harness()
    await h.endTurn()
    expect(h.host()).toBe('acc-b')
    expect(h.restarted).toEqual([
      { ptyId: 'pty-1', followupPrompt: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }
    ])
  })

  it('holds the restart under Pause all and restarts it once at resume-all', async () => {
    await writeForkPauseAll(true, { by: 'cli' })
    const h = harness()
    await h.endTurn()
    expect(h.restarted).toEqual([])
    expect(forkPauseAllHeldAccountSwitchRestarts()).toBe(1)

    await writeForkPauseAll(false, { by: 'cli' })
    await h.settle()
    expect(h.restarted).toEqual([
      { ptyId: 'pty-1', followupPrompt: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }
    ])
    expect(forkPauseAllHeldAccountSwitchRestarts()).toBe(0)

    // Released once: engaging and releasing again restarts nothing more.
    await writeForkPauseAll(true, { by: 'cli' })
    await writeForkPauseAll(false, { by: 'cli' })
    await h.settle()
    expect(h.restarted).toHaveLength(1)
  })

  it('leaves the held pane for the owner at resume-all when limit resume is off', async () => {
    settings = { forkLimitResume: false }
    await writeForkPauseAll(true, { by: 'cli' })
    const h = harness()
    await h.endTurn()
    await writeForkPauseAll(false, { by: 'cli' })
    await h.settle()
    expect(h.restarted).toEqual([])
    expect(forkPauseAllHeldAccountSwitchRestarts()).toBe(0)
  })

  it('never restarts onto an account the owner paused', async () => {
    settings = { pausedAccounts: { claude: ['acc-b'] } }
    const h = harness()
    await h.endTurn()
    expect(h.host()).toBe('acc-b')
    expect(h.restarted).toEqual([])
  })

  it('does not restart a pane an agent guard paused', async () => {
    setForkAgentGuardHeld([PANE_KEY])
    const h = harness()
    await h.endTurn()
    expect(h.restarted).toEqual([])
  })

  it('sends the continue only while the streak is under forkLimitResumeMaxTries', async () => {
    settings = { forkLimitResumeMaxTries: 1 }
    const h = harness()
    await h.endTurn()
    await h.endTurn()
    expect(h.restarted.map((r) => r.followupPrompt)).toEqual([
      NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE,
      undefined
    ])
    // A turn that ends without a limit ends the streak.
    await h.endTurn(false)
    await h.endTurn()
    expect(h.restarted.at(-1)?.followupPrompt).toBe(NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE)
  })
})
