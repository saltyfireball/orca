// BAD-2392: a terminal agent the provider refuses again past the reset it named. BAD-2393: one whose
// own continue was cancelled, or whose limit menu took a key. Real hook server, agent rows, screen,
// sweep, write guard and memo file; only the PTY and the clock are stand-ins.
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LIMIT_RESUME_DEFAULT_MESSAGE, readLimitResumeSettings } from '#shared/fork/limit-resume'
import { AgentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { buildBody, postHookEvent } from '../../agent-hooks/server/testing/server.test-fixtures'
import {
  createDatabase,
  createRuntime,
  LAUNCH_TOKEN,
  PANE_KEY,
  PTY_ID,
  TAB_ID,
  temporaryDirectories,
  WORKTREE_ID
} from '../../runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { detectClaudeTerminalUsageLimit } from '../../runtime/terminal/recovery/terminal-usage-limit-detect'
import { liveLimitResumePorts, readLimitResumeRows } from './limit-resume-host'
import { readLimitResumeMemos, writeLimitResumeMemos } from './limit-resume-memos'
import { LimitResumeSweep } from './limit-resume-sweep'
import { setForkPassedResetReader } from './terminal-late-reset'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const START = Date.UTC(2026, 11, 24, 18, 0)
const RESET = START + 2 * HOUR
const LIMIT = "You've hit your session limit \u00b7 resets 8pm (UTC)"
const settings = readLimitResumeSettings({})
// As Claude Code 2.1.356 draws them.
const SELF_NOTICE = '\u2237 Usage limit reached \u00b7 set to continue automatically at 8pm'
const CANCELLED = '\u2237 Automatic continue cancelled \u00b7 /rate-limit-options to wait again'
const footer = (when: string) => [
  '  \u26a0 Usage limit reached \u00b7 limit resets 8pm',
  `    Continuing ${when} \u00b7 esc to cancel`
]
const LIMIT_MENU = [
  '\u2594'.repeat(60),
  '  What do you want to do?',
  '',
  '  \u276f 1. Stop and wait for limit to reset',
  '    2. Wait here, then continue automatically at 8pm',
  '    3. Upgrade your plan',
  '',
  '  enter to confirm \u00b7 esc to cancel'
]

const cleanups: (() => void)[] = []
beforeEach(() => {
  vi.useFakeTimers({ now: START, toFake: ['Date'], shouldAdvanceTime: true })
})
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  vi.useRealTimers()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

async function claudePane(rows = 30) {
  const db = createDatabase('orca-limit-late-')
  const hooks = new AgentHookServer()
  await hooks.start({ env: 'production', userDataPath: temporaryDirectories.at(-1)! })
  cleanups.push(
    () => hooks.stop(),
    () => db.close()
  )
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'claude',
    connectionId: 'ssh-1',
    foregroundProcess: 'claude',
    getAgentStatusSnapshot: () => hooks.getStatusSnapshot(),
    getAgentStatusSnapshotForPane: (paneKey) => hooks.getStatusSnapshotForPane(paneKey),
    size: { cols: 100, rows }
  })
  // `worktree.ps` reads these; the mailbox store fake has neither.
  Object.assign(runtime.parts.host.requireStore(), {
    getProjectGroups: () => [],
    getFolderWorkspaces: () => []
  })
  await runtime.parts.queries.listTerminals()
  const hook = async (payload: Record<string, unknown>) => {
    vi.setSystemTime(Date.now() + 500)
    const body = buildBody(
      { session_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', ...payload },
      { paneKey: PANE_KEY, tabId: TAB_ID, worktreeId: WORKTREE_ID, launchToken: LAUNCH_TOKEN }
    )
    expect((await postHookEvent(hooks, body)).status).toBe(204)
  }
  let sequence = 0
  /** What the provider answers the next sends with, as soon as Enter goes in. */
  let refusal: string | null = null
  let answering: Promise<void> | undefined
  write.mockImplementation((...args: unknown[]) => {
    // Claude draws the paste in its box; the send waits for that before Enter.
    if (String(args[1]).includes(LIMIT_RESUME_DEFAULT_MESSAGE)) {
      void paint(LIMIT_RESUME_DEFAULT_MESSAGE)
    }
    if (refusal !== null && args[1] === '\r') {
      answering = turn(LIMIT_RESUME_DEFAULT_MESSAGE, refusal, true)
    }
    return true
  })
  const shown: string[] = []
  const paint = async (draft = '', below: string[] = [], menu?: string[]) => {
    const box = ['\u2500'.repeat(60), `\u276f ${draft}`, '\u2500'.repeat(60), ...below]
    const lines = [...shown, ...(menu ?? box)].slice(-rows)
    runtime.parts.ingestion.onPtyData(
      PTY_ID,
      `\x1b]0;\u2733 Claude Code\x07\x1b[H\x1b[2J${lines.join('\r\n')}\x1b[${1 + below.length}A\x1b[${3 + draft.length}G`,
      ++sequence
    )
    await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
  }
  const begin = (prompt: string) => hook({ hook_event_name: 'UserPromptSubmit', prompt })
  /** One turn: the prompt, then the agent's end as the screen and its hook show it. */
  const turn = async (prompt: string, said: string, limited: boolean) => {
    await begin(prompt)
    shown.push(`\u276f ${prompt}`, '', `\u23bf  ${said}`, '')
    await paint()
    await hook(
      limited
        ? { hook_event_name: 'StopFailure', error: 'rate_limit', last_assistant_message: said }
        : { hook_event_name: 'Stop', last_assistant_message: said }
    )
  }
  const path = join(temporaryDirectories.at(-1)!, 'memos.json')
  const start = async () => {
    const memos = await readLimitResumeMemos(path)
    return new LimitResumeSweep({
      ports: liveLimitResumePorts(
        () => runtime,
        async () => (await readLimitResumeRows(runtime)).terminals
      ),
      memos,
      saveMemos: () => writeLimitResumeMemos(path, memos),
      now: Date.now,
      timeZone: 'UTC'
    })
  }
  let sweep = await start()
  setForkPassedResetReader((paneKey, at) => sweep.passedReset(paneKey, at))
  cleanups.push(() => setForkPassedResetReader(() => undefined))
  const sent = () =>
    write.mock.calls.filter(([, data]) => String(data).includes(LIMIT_RESUME_DEFAULT_MESSAGE))
      .length
  return {
    begin,
    turn,
    paint,
    print: (...lines: string[]) => shown.push(...lines),
    press: (data: string, readable = true) => {
      vi.setSystemTime(Date.now() + 50)
      const { terminalScreens } = runtime.parts.screens
      const unread = readable
        ? null
        : vi.spyOn(terminalScreens, 'readRuled').mockReturnValueOnce(null)
      runtime.parts.records.terminalRunFacts.recordInput(PTY_ID, 'driving', data)
      unread?.mockRestore()
    },
    sent,
    working: () =>
      hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } }),
    refuseWith: (line: string | null) => (refusal = line),
    restart: async () => (sweep = await start()),
    entry: () => sweep.entries(settings)[0],
    hookLimit: () =>
      detectClaudeTerminalUsageLimit(hooks.getStatusSnapshotForPane(PANE_KEY)[0]!, Date.now()),
    passAt: async (at: number) => {
      vi.setSystemTime(Math.max(at, Date.now()))
      await sweep.pass(settings)
      await answering
    }
  }
}

// On 12 rows each new refusal scrolls an old one off, so the count of limit lines never grows.
it.each([30, 12])(
  'tries 1, 2, 4 and 8 minutes after each refusal with the passed reset, then stops (%i rows)',
  async (rows) => {
    const pane = await claudePane(rows)
    await pane.turn('work', LIMIT, true)
    await pane.passAt(START + MINUTE)
    expect(pane.entry()).toMatchObject({ resetsAt: RESET, resumeAt: RESET + MINUTE })
    pane.refuseWith(LIMIT)
    await pane.passAt(RESET + MINUTE)
    for (const [index, minutes] of [1, 2, 4, 8].entries()) {
      expect(pane.sent()).toBe(index + 1)
      const seen = Date.now() + 20_000
      // The hook's reader, which words the coordinator's mail and the account's cooldown.
      expect(pane.hookLimit()).toEqual({
        blockers: [{ provider: 'claude', scope: '5h' }],
        window: 'session'
      })
      await pane.passAt(seen)
      expect(pane.entry()).toMatchObject({
        resetsAt: RESET,
        resumeAt: expect.closeTo(seen + minutes * MINUTE, -3),
        state: 'parked',
        tries: index + 1
      })
      if (minutes === 4) {
        await pane.restart()
      }
      await pane.passAt(seen + minutes * MINUTE - 5000)
      expect(pane.sent()).toBe(index + 1)
      await pane.passAt(seen + minutes * MINUTE + 1000)
    }
    await pane.passAt(Date.now() + 20_000)
    expect(pane.entry()).toMatchObject({ resetsAt: RESET, state: 'exhausted', tries: 5 })
    await pane.passAt(Date.now() + 25 * HOUR)
    expect(pane.sent()).toBe(5)
  }
)

it('still reads tomorrow for a first limit, and for a new one after a resume that was let through', async () => {
  const pane = await claudePane()
  const daily = "You've hit your limit \u00b7 resets 5pm (UTC)"
  const due = START + 23 * HOUR
  await pane.turn('work', daily, true)
  await pane.passAt(START + MINUTE)
  expect(pane.entry()?.resetsAt).toBe(due)
  expect(pane.hookLimit()?.resetsAt).toBe(due)

  await pane.passAt(due + MINUTE)
  expect(pane.sent()).toBe(1)
  await pane.begin('continue')
  for (let minute = 1; minute <= 11; minute++) {
    vi.setSystemTime(Date.now() + MINUTE)
    await pane.working()
    await pane.passAt(Date.now())
  }
  await pane.turn('more', daily, true)
  await pane.passAt(Date.now() + 1000)
  expect(pane.entry()).toMatchObject({ resetsAt: due + 24 * HOUR, state: 'parked' })
  expect(pane.hookLimit()?.resetsAt).toBe(due + 24 * HOUR)
})

it.each([
  ['cancelled', [CANCELLED]],
  ['lost with a closed Claude', []]
])(
  "leaves Claude's own continue to it, and resumes at its time once that is %s",
  async (_how, said) => {
    const pane = await claudePane()
    await pane.turn('work', LIMIT, true)
    pane.print(SELF_NOTICE)
    await pane.paint('', footer('automatically at 8pm'))
    await pane.passAt(START + MINUTE)
    expect(pane.entry()).toBeUndefined()

    pane.print(...said)
    await pane.paint()
    await pane.passAt(START + 2 * MINUTE)
    expect(pane.entry()).toMatchObject({ resetsAt: RESET, resumeAt: RESET + MINUTE })
    await pane.passAt(RESET + 30_000)
    expect(pane.sent()).toBe(0)
    await pane.passAt(RESET + MINUTE)
    expect(pane.sent()).toBe(1)
  }
)

it('sends nothing past the reset while Claude is about to continue by itself', async () => {
  const pane = await claudePane()
  await pane.turn('work', LIMIT, true)
  pane.print(SELF_NOTICE)
  await pane.paint('', footer('shortly'))
  await pane.passAt(RESET + 30_000)
  expect(pane.entry()).toBeUndefined()
  pane.print('\u2237 Usage limit reset \u00b7 Continuing automatically', '', '\u25cf Done.', '')
  await pane.paint()
  await pane.passAt(RESET + 2 * MINUTE)
  expect(pane.entry()).toBeUndefined()
  await pane.passAt(RESET + 25 * HOUR)
  expect(pane.sent()).toBe(0)
})

it.each([
  ['', true],
  [' whose screen main cannot read at once', false]
])(
  "takes no key pressed in Claude's limit menu%s for a draft, and never types into it",
  async (_pane, readable) => {
    const pane = await claudePane()
    await pane.turn('work', LIMIT, true)
    await pane.paint('', [], LIMIT_MENU)
    await pane.passAt(START + MINUTE)
    pane.press('\x1b[B', readable)
    await pane.passAt(RESET + MINUTE)
    expect(pane.sent()).toBe(0)
    expect(pane.entry()).toMatchObject({ resetsAt: RESET, state: 'held' })

    pane.press('\r', readable)
    await pane.paint()
    await pane.passAt(Date.now() + MINUTE)
    expect(pane.sent()).toBe(1)
  }
)

it.each([
  ['before the menu opened', true],
  ['after the menu closed', false]
])('still holds for keys typed %s', async (_when, before) => {
  const pane = await claudePane()
  await pane.turn('work', LIMIT, true)
  await pane.passAt(START + MINUTE)
  if (before) {
    pane.press('x')
  }
  await pane.paint('', [], LIMIT_MENU)
  pane.press('\r')
  await pane.paint()
  if (!before) {
    pane.press('x')
  }
  await pane.passAt(RESET + MINUTE)
  expect(pane.sent()).toBe(0)
  expect(pane.entry()?.state).toBe('held')
})
