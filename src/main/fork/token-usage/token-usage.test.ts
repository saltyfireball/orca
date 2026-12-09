// BAD-1367: `orca usage tokens` through the real wiring: Claude Code session logs on disk, the
// real scan handler behind the real worker request queue, Orca's real orchestration and bot-items
// databases, a paired server answering fork.tokenUsage.machine from its own logs and databases,
// and the desktop's report. Every bot adds up to its host; a server's worker counts under the bot
// whose chat started it; each message id counts once; no message text leaves a machine.
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { inProcessWorker } from '../../worker-threads/in-process-worker.test-fixture'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import { TOKEN_USAGE_WORKER_ENTRY_FILENAME, TokenUsageClient } from './token-usage-client'
import { _resetTokenUsageCachesForTests, handleTokenUsageScan } from './token-usage-worker-handler'
import {
  readForkTokenUsageMachine,
  readForkTokenUsageReport,
  type TokenUsageDeps
} from './token-usage-service'
import { tokenUsageFacts, type TokenUsageFactRecord } from './token-usage-facts'
import { formatTokenUsage } from '../../../cli/fork/usage-tokens-handlers'
import {
  FORK_TOKEN_FIELDS,
  type ForkTokenCounts,
  type ForkTokenUsageReport
} from '../../../shared/fork/token-usage'
import {
  addDispatch,
  addRemoteDispatch,
  addStartedByBot,
  appendLog,
  assistantRow,
  botItemsDb,
  NOW,
  orchestrationDb,
  projectLog,
  userRow,
  type Usage
} from './token-usage.test-fixture'

const LARGE = 'claude-test-large'
const SMALL = 'claude-test-small'
const U = {
  a11: { in: 10, read: 1000, write: 200, out: 60 },
  a12: { in: 5, read: 500, write: 0, out: 20 },
  a21: { in: 3, read: 300, write: 30, out: 7 },
  w1: { in: 20, read: 2000, write: 100, out: 80 },
  wsub: { in: 1, read: 100, write: 10, out: 5 },
  p1: { in: 2, read: 20, write: 2, out: 2 },
  t1: { in: 4, read: 40, write: 4, out: 4 },
  tw: { in: 6, read: 60, write: 6, out: 6 },
  x1: { in: 7, read: 70, write: 7, out: 7 },
  s1: { in: 30, read: 3000, write: 300, out: 90 },
  s2: { in: 8, read: 80, write: 8, out: 8 },
  s3: { in: 9, read: 90, write: 9, out: 9 }
} satisfies Record<string, Usage>

function counts(...usages: Usage[]): ForkTokenCounts {
  return {
    messages: usages.length,
    input: usages.reduce((sum, usage) => sum + usage.in, 0),
    cacheRead: usages.reduce((sum, usage) => sum + usage.read, 0),
    cacheWrite: usages.reduce((sum, usage) => sum + usage.write, 0),
    output: usages.reduce((sum, usage) => sum + usage.out, 0)
  }
}

function record(
  sessionId: string,
  native: string[],
  workspaceId: string,
  name?: string
): TokenUsageFactRecord {
  return {
    sessionId,
    providerHandleChain: native.map((nativeId) => ({ handle: { agent: 'claude', nativeId } })),
    location: { workspaceId },
    ...(name ? { conversationName: name, conversationNameSource: 'user' as const } : {}),
    ...(name ? {} : { conversationName: 'AUTO-NAME-FROM-A-PROMPT' })
  }
}

let dir: string
let client: TokenUsageClient
let open: { close: () => void }[] = []

function machine(
  root: string,
  logs: string,
  records: TokenUsageFactRecord[],
  bots: Parameters<typeof tokenUsageFacts>[0]['bots']
): TokenUsageDeps {
  return {
    scan: (body) => client.scan(body),
    facts: () =>
      tokenUsageFacts({ bots, records, userDataPath: root, botsRoot: join(root, 'bots') }),
    roots: () => [logs],
    cacheFile: join(root, 'fork-token-usage-cache.json'),
    listEnvironments: () => [],
    callEnvironment: () => Promise.reject(new Error('no servers')),
    now: () => NOW
  }
}

const BOTS = [
  { id: 'bot-scout', name: 'Scout', folder: 'scout', folderWorkspaceId: 'home-scout' },
  { id: 'bot-pip', name: 'Pip', folder: 'pip', folderWorkspaceId: 'home-pip' }
]

function desktopFixture(): TokenUsageDeps {
  const root = join(dir, 'desktop')
  const logs = join(root, 'claude', 'projects')
  const homeCwd = join(root, 'bots', 'scout')
  const twPath = join(root, 'work', 'tw')
  appendLog(projectLog(logs, '-bots-scout', 'claude-a1'), [
    assistantRow({
      id: 'a11',
      session: 'claude-a1',
      hoursAgo: 1,
      model: LARGE,
      cwd: homeCwd,
      usage: { ...U.a11, out: 40 },
      text: 'SECRET-TEXT-ONE'
    }),
    assistantRow({
      id: 'a11',
      session: 'claude-a1',
      hoursAgo: 1,
      model: LARGE,
      cwd: homeCwd,
      usage: U.a11
    }),
    userRow('claude-a1', 1, 'SECRET-PROMPT'),
    assistantRow({
      id: 'a12',
      session: 'claude-a1',
      hoursAgo: 48,
      model: LARGE,
      cwd: homeCwd,
      usage: U.a12
    }),
    '{not json',
    assistantRow({
      id: 'old',
      session: 'claude-a1',
      hoursAgo: 240,
      model: LARGE,
      cwd: homeCwd,
      usage: U.a12
    })
  ])
  // After a /clear: the same chat, a new Claude session whose log copies an earlier message.
  appendLog(projectLog(logs, '-bots-scout', 'claude-a2'), [
    assistantRow({
      id: 'a11',
      session: 'claude-a1',
      hoursAgo: 1,
      model: LARGE,
      cwd: homeCwd,
      usage: U.a11
    }),
    assistantRow({
      id: 'a21',
      session: 'claude-a2',
      hoursAgo: 2,
      model: SMALL,
      cwd: homeCwd,
      usage: U.a21
    })
  ])
  appendLog(projectLog(logs, '-work-w1', 'claude-w1'), [
    assistantRow({
      id: 'w1',
      session: 'claude-w1',
      hoursAgo: 3,
      model: LARGE,
      cwd: '/w1',
      usage: U.w1
    })
  ])
  appendLog(join(logs, '-work-w1', 'claude-w1', 'subagents', 'agent-q.jsonl'), [
    assistantRow({
      id: 'wsub',
      session: 'claude-w1',
      hoursAgo: 3,
      model: SMALL,
      cwd: '/w1',
      usage: U.wsub
    })
  ])
  appendLog(projectLog(logs, '-plain', 'claude-p'), [
    assistantRow({
      id: 'p1',
      session: 'claude-p',
      hoursAgo: 5,
      model: SMALL,
      cwd: '/plain',
      usage: U.p1
    })
  ])
  appendLog(projectLog(logs, '-bots-pip', 'claude-t'), [
    assistantRow({
      id: 't1',
      session: 'claude-t',
      hoursAgo: 6,
      model: LARGE,
      cwd: join(root, 'bots', 'pip', 'notes'),
      usage: U.t1
    })
  ])
  appendLog(projectLog(logs, '-work-tw', 'claude-tw'), [
    assistantRow({
      id: 'tw',
      session: 'claude-tw',
      hoursAgo: 7,
      model: LARGE,
      cwd: twPath,
      usage: U.tw
    })
  ])
  appendLog(projectLog(logs, '-elsewhere', 'claude-x'), [
    assistantRow({
      id: 'x1',
      session: 'claude-x',
      hoursAgo: 8,
      model: SMALL,
      cwd: '/elsewhere',
      usage: U.x1
    })
  ])
  const db = orchestrationDb(join(root, 'orchestration.db'))
  addDispatch(db, {
    id: 'ctx_w1',
    task: 'task_w1',
    assignee: 'orca-worker-1',
    creator: 'orca-scout-home'
  })
  addDispatch(db, {
    id: 'ctx_tw',
    task: 'task_tw',
    creator: 'orca-scout-home',
    worktreeId: `repo-1::${twPath}`
  })
  addRemoteDispatch(db, {
    id: 'ctx_r1',
    task: 'task_r1',
    creator: 'orca-scout-home',
    environmentId: 'env-1'
  })
  open.push(db)
  open.push(
    botItemsDb(join(root, 'bot-items.sqlite'), [
      { number: 7, title: 'Tidy the docs', ownerBotId: 'bot-scout', dispatchId: 'ctx_w1' },
      { number: 8, title: 'Ship the fix', ownerBotId: 'bot-scout', dispatchId: 'ctx_r1' }
    ])
  )
  return machine(
    root,
    logs,
    [
      record('orca-scout-home', ['claude-a1', 'claude-a2'], 'folder:home-scout', 'Daily plan'),
      record('orca-worker-1', ['claude-w1'], 'repo-1::/w1'),
      record('orca-plain', ['claude-p'], 'repo-1::/plain')
    ],
    BOTS
  )
}

function serverFixture(): TokenUsageDeps {
  const root = join(dir, 'server')
  const logs = join(root, 'claude', 'projects')
  appendLog(projectLog(logs, '-srv', 'claude-s1'), [
    assistantRow({
      id: 's1',
      session: 'claude-s1',
      hoursAgo: 4,
      model: LARGE,
      cwd: '/srv/w',
      usage: U.s1
    })
  ])
  appendLog(projectLog(logs, '-srv', 'claude-s2'), [
    assistantRow({
      id: 's2',
      session: 'claude-s2',
      hoursAgo: 9,
      model: SMALL,
      cwd: '/srv/w2',
      usage: U.s2
    })
  ])
  appendLog(projectLog(logs, '-srv', 'claude-s3'), [
    assistantRow({
      id: 's3',
      session: 'claude-s3',
      hoursAgo: 10,
      model: LARGE,
      cwd: '/srv/x',
      usage: U.s3
    })
  ])
  const db = orchestrationDb(join(root, 'orchestration.db'))
  addDispatch(db, { id: 'ctx_r1', task: 'task_r1', assignee: 'srv-worker' })
  addDispatch(db, { id: 'ctx_r2', task: 'task_r2', assignee: 'srv-worker-2' })
  addStartedByBot(db, 'ctx_r2', 'Pip')
  open.push(db)
  return machine(
    root,
    logs,
    [
      record('srv-worker', ['claude-s1'], 'repo-9::/srv/w'),
      record('srv-worker-2', ['claude-s2'], 'repo-9::/srv/w2')
    ],
    []
  )
}

function withServers(desktop: TokenUsageDeps, server: TokenUsageDeps): TokenUsageDeps {
  return {
    ...desktop,
    listEnvironments: () => [
      { id: 'env-1', name: 'lab-server' },
      { id: 'env-2', name: 'old-server' },
      { id: 'env-3', name: 'gone-server' }
    ],
    callEnvironment: async (id, method, params) => {
      if (id === 'env-2') {
        throw Object.assign(new Error('unknown'), { code: 'method_not_found' })
      }
      if (id === 'env-3' || method !== 'fork.tokenUsage.machine') {
        throw Object.assign(new Error('late'), { code: 'runtime_timeout' })
      }
      // Over the wire: plain JSON.
      return JSON.parse(
        JSON.stringify(await readForkTokenUsageMachine(server, params as { windows?: string[] }))
      )
    }
  }
}

function group(report: ForkTokenUsageReport, label: string) {
  const window = report.windows.find((entry) => entry.label === label)
  if (!window) {
    throw new Error(`no ${label} window`)
  }
  return window
}

function bot(
  report: ForkTokenUsageReport,
  label: string,
  name: string | null
): ForkTokenCounts | undefined {
  return group(report, label).bots.find((entry) => entry.bot === name)?.total
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fork-token-usage-'))
  client = new TokenUsageClient(inProcessWorker(handleTokenUsageScan).factory)
  _resetTokenUsageCachesForTests()
})

afterEach(() => {
  client.dispose()
  for (const db of open) {
    db.close()
  }
  open = []
  rmSync(dir, { recursive: true, force: true })
})

describe('token usage through the real wiring (BAD-1367)', () => {
  it('adds every bot up to its hosts and counts a server worker under its bot', async () => {
    const report = await readForkTokenUsageReport(
      withServers(desktopFixture(), serverFixture()),
      {}
    )
    expect(report.machines).toEqual([
      { name: 'this machine', status: 'ok' },
      { name: 'lab-server', status: 'ok' },
      { name: 'old-server', status: 'no-probe' },
      { name: 'gone-server', status: 'unreachable' }
    ])
    for (const label of ['24h', '7d']) {
      const window = group(report, label)
      for (const field of FORK_TOKEN_FIELDS) {
        const bots = window.bots.reduce((sum, entry) => sum + entry.total[field], 0)
        const hosts = window.hosts.reduce((sum, entry) => sum + entry.total[field], 0)
        expect(bots).toBe(window.total.total[field])
        expect(hosts).toBe(window.total.total[field])
      }
    }
    expect(bot(report, '24h', 'Scout')).toEqual(counts(U.a11, U.a21, U.w1, U.wsub, U.tw, U.s1))
    expect(bot(report, '7d', 'Scout')).toEqual(
      counts(U.a11, U.a12, U.a21, U.w1, U.wsub, U.tw, U.s1)
    )
    expect(bot(report, '24h', 'Pip')).toEqual(counts(U.t1, U.s2))
    expect(bot(report, '24h', null)).toEqual(counts(U.p1, U.x1, U.s3))
    const top = group(report, '24h').top
    expect(top).toHaveLength(9)
    expect(top[0]).toMatchObject({
      host: 'lab-server',
      kind: 'worker',
      bot: 'Scout',
      dispatchId: 'ctx_r1',
      taskId: 'task_r1',
      item: { number: 8, title: 'Ship the fix' },
      total: counts(U.s1)
    })
    expect(top.find((row) => row.dispatchId === 'ctx_w1')).toMatchObject({
      host: 'this machine',
      bot: 'Scout',
      item: { number: 7, title: 'Tidy the docs' },
      sessions: 1,
      models: { [LARGE]: counts(U.w1), [SMALL]: counts(U.wsub) }
    })
    expect(top.find((row) => row.orcaSessionId === 'orca-scout-home')).toMatchObject({
      kind: 'chat',
      name: 'Daily plan',
      sessions: 2,
      total: counts(U.a11, U.a21)
    })
    expect(top.find((row) => row.dispatchId === 'ctx_tw')).toMatchObject({
      kind: 'worker',
      bot: 'Scout'
    })
    expect(top.find((row) => row.dispatchId === 'ctx_r2')).toMatchObject({ bot: 'Pip' })
    const text = JSON.stringify(report)
    for (const words of ['SECRET', 'AUTO-NAME', 'Private words']) {
      expect(text).not.toContain(words)
    }
  })

  it('keeps one bot on --bot and reads only what changed, from a saved cache too', async () => {
    const desktop = desktopFixture()
    const scout = await readForkTokenUsageReport(desktop, { bot: 'scout', windows: ['24h'] })
    expect(group(scout, '24h').bots.map((entry) => entry.bot)).toEqual(['Scout'])
    expect(group(scout, '24h').total.total).toEqual(counts(U.a11, U.a21, U.w1, U.wsub, U.tw))

    const log = projectLog(join(dir, 'desktop', 'claude', 'projects'), '-plain', 'claude-p')
    const sizeBefore = statSync(log).size
    const more = { in: 100, read: 0, write: 0, out: 1 }
    appendLog(log, [
      assistantRow({
        id: 'p2',
        session: 'claude-p',
        hoursAgo: 0.5,
        model: SMALL,
        cwd: '/plain',
        usage: more
      })
    ])
    expect(statSync(log).size).toBeGreaterThan(sizeBefore)
    const next = await readForkTokenUsageReport(desktop, { local: true, windows: ['24h'] })
    expect(bot(next, '24h', null)).toEqual(counts(U.p1, U.x1, more))

    // A new worker thread starts from the saved cache and the same numbers come out.
    _resetTokenUsageCachesForTests()
    client.dispose()
    client = new TokenUsageClient(inProcessWorker(handleTokenUsageScan).factory)
    const again = await readForkTokenUsageReport(desktop, { local: true, windows: ['24h'] })
    expect(group(again, '24h').total).toEqual(group(next, '24h').total)
  })

  // The worker entry was built but not shipped to Linux servers, so every scan failed at once and
  // each ask answered "still reading its logs the first time" for good.
  it('says why a machine cannot read its logs instead of reading forever', async () => {
    const missingEntry = join(dir, 'install', TOKEN_USAGE_WORKER_ENTRY_FILENAME)
    const broken = new TokenUsageClient(() =>
      spawnWorkerThread(missingEntry, { name: 'orca-usage-scan' })
    )
    open.push({ close: () => broken.dispose() })
    const server: TokenUsageDeps = {
      ...serverFixture(),
      scan: (body) => broken.scan(body),
      lastScanError: () => broken.lastError(),
      scanWaitMs: 10_000
    }
    // ast-grep-ignore: test-no-wall-clock -- the bound under test is the real wait of a real scan.
    const started = Date.now()
    const report = await readForkTokenUsageReport(withServers(desktopFixture(), server), {})
    // ast-grep-ignore: test-no-wall-clock -- the bound under test is the real wait of a real scan.
    expect(Date.now() - started).toBeLessThan(10_000)
    const lab = report.machines.find((entry) => entry.name === 'lab-server')
    expect(lab).toMatchObject({ status: 'failed' })
    expect(lab?.error).toContain('fork-token-usage-worker-entry')
    expect(report.machines[0]).toEqual({ name: 'this machine', status: 'ok' })

    const local = await readForkTokenUsageReport(server, { local: true })
    expect(local.machines).toEqual([
      { name: 'this machine', status: 'failed', error: expect.stringContaining('worker') }
    ])
    expect(local.windows).toEqual([])
    expect(formatTokenUsage(local)).toContain('this machine (could not read its logs: ')
  })

  it('reports an earlier failed scan when a later one outlasts the wait', async () => {
    const worker = inProcessWorker(handleTokenUsageScan)
    let asks = 0
    worker.controls.crashesOn = () => ++asks === 1
    worker.controls.hangsOn = () => asks >= 2
    client.dispose()
    client = new TokenUsageClient(worker.factory)
    const desktop: TokenUsageDeps = {
      ...desktopFixture(),
      lastScanError: () => client.lastError(),
      scanWaitMs: 300
    }
    const first = await readForkTokenUsageMachine(desktop, {})
    expect(first).toMatchObject({ failed: expect.stringContaining('exited with code 1') })
    const second = await readForkTokenUsageMachine(desktop, {})
    expect(second).toMatchObject({ failed: expect.stringContaining('exited with code 1') })
  })
})
