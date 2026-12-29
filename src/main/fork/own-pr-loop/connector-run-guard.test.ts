// BAD-2001 and BAD-2031: GitHub rules through the connector's real
// run hook: createConnectorCloud's machine, handed each raw delivery by the poll client's
// dispatchDelivery, into a real store, AutomationService, run writer and bot dispatcher. An
// outsider's pull request opened, pushed or finishing CI starts no rule and folds into no run; it is
// kept as a skipped run with the reason. The owner's and a Who can ask member's still start it.
// BAD-2031: a github.ci_failed rule whose agent keeps dispatching an always-failing workflow is held
// after a few starts on that workflow and commit, says so in the Decision inbox, and starts again after
// Dismiss or on a new commit; scheduled failures days apart on one commit still each start it.
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  EVENT_ONLY_SCHEDULE,
  type AutomationEventTrigger
} from '../../../shared/automation-event-triggers'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { AutomationService } from '../../automations/automation-service'
import { createBotAutomationDispatcher } from '../../automations/bot-automation-launch'
import {
  fakeResults,
  fakeSessions,
  seedBot,
  seedBotAutomation
} from '../../automations/bot-automation.test-fixture'
import type { ConnectorCloud, ConnectorCloudOptions } from '../../connector-cloud/connector-cloud'
import {
  createConnectorCloud,
  type ConnectorCloudHost
} from '../../connector-cloud/connector-cloud-install'
import { dispatchDelivery } from '../../connector-cloud/connector-deliveries'
import { fakeSeam } from '../../connector-cloud/fake-connector-seam.test-fixture'
import type { ExternalConversationHost } from '../../external-conversations/external-conversation-host'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import type { Store } from '../../persistence/loading-store/store'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { GITHUB_OUTSIDE_REASON } from '../blackfish-connector/ci-failed-asker'
import {
  inboxSourceItems,
  pauseFromInboxSource,
  registerForkInboxSource
} from '../idle-recovery/idle-recovery-sources'
import { structuredWorkerProcessIncarnation } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-incarnation'
import { ciRunCommits, ciRunCommitsOf, forkObserveCiRunCalls } from './ci-run-commits'
import { CI_LOOP_REASON, CI_LOOP_STARTS } from './own-pr-loop-guard'
import { CI_FIX_LOOP_REASON } from './ci-fix-loop-guard'
import { withFlatParts } from '../flat-runtime.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

// BAD-2052: the worktrees runs' workers are in, by selector, and GitHub's newest pass of a workflow.
const worktrees = new Map<string, { branch: string; path: string }>()
let lastPass = ''
vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: async () => ({ stdout: `${lastPass}\n`, stderr: '' })
}))

// BAD-2098: what each run's chat did, as its journal keeps it; a chat with no entry did nothing.
const chatCalls = new Map<string, object[]>()
const chatHost = {
  deps: {
    store: {
      listConversations: () => [],
      getConversation: () => null
    }
  },
  history: async ({ sessionId }: { sessionId: string }) => ({
    ok: true,
    page: { items: chatCalls.get(sessionId) ?? [], hasOlder: false }
  })
}

const OWNER = '100'
const MEMBER = '300'
const OUTSIDER = '400'
const START = Date.UTC(2026, 11, 20, 12, 0, 0)
let clock = START
let orchestration: OrchestrationDb

type Deliver = (
  rule: string,
  event: Record<string, unknown> & { key: string; actorId: string },
  automationId?: string
) => Promise<boolean>

function machineOf(cloud: ConnectorCloud | null) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the options the connector was made with; the poll client reads its machine from them.
  const options = (cloud as unknown as { options: ConnectorCloudOptions } | null)?.options
  if (!options) {
    throw new Error('no connector cloud')
  }
  return options.machine
}

/** A bot automation with these rules, and a deliver that hands the connector a raw trigger delivery. */
async function setup(rules: AutomationEventTrigger[]) {
  const store: Store = await createStore()
  const bot = seedBot(store, {
    members: [
      { id: MEMBER, name: 'sample-member', source: 'github' },
      // The same id on another service is not a GitHub member.
      { id: OUTSIDER, name: 'slack-namesake', source: 'slack' }
    ]
  })
  const automation = seedBotAutomation(
    store,
    bot,
    {},
    { name: 'Review pull requests', ...EVENT_ONLY_SCHEDULE, on: rules }
  )
  const sessions = fakeSessions()
  sessions.startConversation.mockImplementation(async () => ({
    sessionId: randomUUID(),
    clientMessageId: 'message',
    fingerprint: 'fingerprint'
  }))
  const { results } = fakeResults()
  const service = new AutomationService(store, {
    tickMs: 60_000,
    botDispatcher: createBotAutomationDispatcher(
      sessions,
      results,
      undefined,
      () => BOT_WORK_CHOICE_DEFAULTS
    )
  })
  const runtime = withFlatParts({
    runAutomationForEvent: (...args: Parameters<AutomationService['runForEvent']>) =>
      service.runForEvent(...args),
    onBotsWritten: () => () => {},
    botItems: { slackDrain: null },
    getOrchestrationDb: () => orchestration,
    showManagedTerminalWorkspace: async (selector: string) => {
      const worktree = worktrees.get(selector)
      if (!worktree) {
        throw new Error('selector_not_found')
      }
      return worktree
    }
  })
  const cloud = createConnectorCloud({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a trigger delivery reaches only these runtime members; the rest of the host is read lazily for other kinds.
    runtime: runtime as unknown as ConnectorCloudHost['runtime'],
    store,
    userDataPath: testState.dir,
    kind: 'serve',
    isFenced: () => false,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: read only for a bot on GitHub's hello and a webhook's call, neither of which these deliveries are.
    gitHubInstallations: {} as ConnectorCloudHost['gitHubInstallations'],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    webhooks: {} as ConnectorCloudHost['webhooks'],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    google: {} as ConnectorCloudHost['google']
  })
  const machine = machineOf(cloud)
  const seam = fakeSeam().seam
  const deliver: Deliver = async (rule, event, automationId = automation.id) => {
    clock += 1_000
    vi.setSystemTime(clock)
    const raw = {
      kind: 'trigger',
      deliveryId: `del-${event.key}`,
      expiresAt: clock + 60_000,
      conversation: { source: 'github', externalId: `acme/web:${event.key}` },
      automationId,
      triggerId: rule,
      botId: bot.id,
      event: {
        occurredAt: clock,
        place: 'acme/web',
        ...(event.actorId === OWNER ? { fromOwner: true } : {}),
        ...event
      }
    }
    const dispatched = dispatchDelivery(
      seam,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a trigger delivery never reaches the conversation host.
      {} as ExternalConversationHost,
      machine,
      raw,
      (expiresAt) => expiresAt - Date.now()
    )
    return (await dispatched?.done)?.outcome === 'accepted'
  }
  const runsOf = (automationId: string) =>
    store.listAutomationRuns(automationId).toSorted((a, b) => a.createdAt - b.createdAt)
  const runs = () => runsOf(automation.id)
  /** Another automation of the bot, and its runs. */
  const another = (name: string, on: AutomationEventTrigger[]) => {
    const { id } = seedBotAutomation(store, bot, {}, { name, ...EVENT_ONLY_SCHEDULE, on })
    return { id, runs: () => runsOf(id) }
  }
  return { store, bot, automation, sessions, deliver, runs, another }
}

describe('GitHub rules through the connector run hook', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-connector-run-guard-test-'))
    clock = START
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(clock)
    vi.stubEnv('ORCA_CLOUD_API_URL', 'http://127.0.0.1:9')
    vi.stubEnv('ORCA_CLOUD_CLIENT_ID', 'connector-run-guard-test')
    setAppEnvironment({
      getPath: () => testState.dir,
      getAppPath: () => testState.dir,
      getVersion: () => '0.0.0-test',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    orchestration = new OrchestrationDb(':memory:')
    worktrees.clear()
    chatCalls.clear()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard reads only these members of the chat host.
    setStructuredAgentSessionHost(chatHost as never)
    lastPass = ''
    registerForkInboxSource({
      id: 'pr-loop',
      items: async () => [],
      answer: async () => null,
      dismiss: async () => false
    })
  })
  afterEach(async () => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    orchestration.close()
    setStructuredAgentSessionHost(null)
    await closeTestStores()
    removeTreeSync(testState.dir)
  })

  const rule = (id: string, event: string, extra: object = {}): AutomationEventTrigger =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a saved github rule, as the CLI writes it.
    ({ id, source: 'github', event, in: ['acme/web'], ...extra }) as AutomationEventTrigger

  it("starts no rule without from= for an outsider's pull request, and keeps each as a skipped run", async () => {
    const events = ['pr_opened', 'pr_pushed', 'pr_ready', 'ci_failed']
    const { deliver, runs, sessions } = await setup(events.map((event) => rule(event, event)))
    for (const event of events) {
      expect(
        await deliver(event, {
          key: `outside-${event}`,
          actorId: OUTSIDER,
          actor: 'sample-outsider',
          subject: 'acme/web#7'
        })
      ).toBe(false)
    }
    expect(sessions.startConversation).not.toHaveBeenCalled()
    expect(runs().map((run) => [run.event?.event, run.status])).toEqual(
      events.map((event) => [event, 'skipped_unavailable'])
    )
    for (const run of runs()) {
      expect(run.error).toContain(GITHUB_OUTSIDE_REASON)
      expect(run.error).toContain('sample-outsider is not')
    }
    // A resend of a refused event finds its skipped run and adds nothing.
    await deliver('pr_opened', {
      key: 'outside-pr_opened',
      actorId: OUTSIDER,
      subject: 'acme/web#7'
    })
    expect(runs()).toHaveLength(events.length)
  })

  it("starts the rule for the owner's and a member's pull requests, and never folds an outsider's push into their run", async () => {
    const { deliver, runs, sessions } = await setup([
      rule('opened', 'pr_opened'),
      rule('pushed', 'pr_pushed')
    ])
    // The owner's own pr_opened reaches only a from=me rule (upstream), so the owner pushes.
    expect(await deliver('pushed', { key: 'own-1', actorId: OWNER, subject: 'acme/web#1' })).toBe(
      true
    )
    expect(
      await deliver('opened', { key: 'member-2', actorId: MEMBER, subject: 'acme/web#2' })
    ).toBe(true)
    await vi.waitFor(() => expect(sessions.startConversation).toHaveBeenCalledTimes(2))
    // The member's run is unfinished; the outsider's push on that pull request does not reach it.
    expect(
      await deliver('pushed', { key: 'outside-3', actorId: OUTSIDER, subject: 'acme/web#2' })
    ).toBe(false)
    const all = runs()
    expect(all.map((run) => [run.event?.actorId, run.status.startsWith('skipped_')])).toEqual([
      [OWNER, false],
      [MEMBER, false],
      [OUTSIDER, true]
    ])
    expect(all[1]?.eventKeys ?? []).not.toContain('outside-3')
    expect(sessions.startConversation).toHaveBeenCalledTimes(2)
  })

  it("lets a rule whose from= names the outsider, or one following the outsider's pull request by subject=, take it", async () => {
    const { deliver, runs } = await setup([
      rule('opened', 'pr_opened', { from: [OUTSIDER] }),
      rule('passed', 'ci_passed', { subject: 'acme/web#9' })
    ])
    expect(
      await deliver('opened', { key: 'named-1', actorId: OUTSIDER, subject: 'acme/web#9' })
    ).toBe(true)
    expect(
      await deliver('passed', { key: 'passed-2', actorId: OUTSIDER, subject: 'acme/web#9' })
    ).toBe(true)
    expect(runs().filter((run) => run.status.startsWith('skipped_'))).toEqual([])
  })

  describe('a ci_failed rule whose agent dispatches the workflow again', () => {
    const SHA = 'a'.repeat(40)
    const ci = (headSha: string, dispatched: boolean) => ({
      repoId: '777',
      workflowId: '55',
      headSha,
      ...(dispatched ? { dispatched: true } : {})
    })
    let run = 0
    const failure = (headSha = SHA, dispatched = true) => ({
      key: `ci-${++run}`,
      actorId: OWNER,
      text: 'Tests: failure',
      ci: ci(headSha, dispatched)
    })
    const ciRows = async () =>
      (await inboxSourceItems()).filter(
        (row) => row.source === 'pr-loop' && row.title.includes('CI failure')
      )

    it('holds the rule after the limit, says so, and lets Dismiss or a new commit start it again', async () => {
      const { deliver, runs, automation } = await setup([rule('failed', 'ci_failed')])
      for (let index = 0; index < CI_LOOP_STARTS + 1; index += 1) {
        expect(await deliver('failed', failure())).toBe(true)
      }
      expect(runs().map((entry) => entry.status.startsWith('skipped_'))).toEqual([
        ...Array.from({ length: CI_LOOP_STARTS }, () => false),
        true
      ])
      expect(runs().at(-1)?.error).toContain(CI_LOOP_REASON)
      // No run sees the workflow fields the cloud sent; only the host's own key is kept.
      expect(runs()[0]?.event).not.toHaveProperty('ci')
      expect(runs()[0]?.event?.ciLoop).toBe(`777:55:${SHA}`)
      const rows = await ciRows()
      expect(rows).toHaveLength(1)
      expect(rows[0]?.question).toContain(CI_LOOP_REASON)

      // Held: another dispatched failure on that commit starts nothing either.
      expect(await deliver('failed', failure())).toBe(true)
      expect(runs().at(-1)?.status).toBe('skipped_unavailable')
      // A new commit is a new count.
      expect(await deliver('failed', failure('b'.repeat(40)))).toBe(true)
      expect(runs().at(-1)?.status.startsWith('skipped_')).toBe(false)

      // The owner dismisses the row: the next dispatched failure on the held commit starts it.
      const dismissed = await pauseFromInboxSource(
        { chatId: `pr-loop:${automation.id}`, paused: true, source: 'pr-loop' },
        0
      )
      expect(dismissed.saved).toBe(true)
      expect(await ciRows()).toEqual([])
      expect(await deliver('failed', failure())).toBe(true)
      expect(runs().at(-1)?.status.startsWith('skipped_')).toBe(false)
    })

    it('still starts the rule for each scheduled failure on one commit, days apart (BAD-2024)', async () => {
      const { deliver, runs } = await setup([rule('failed', 'ci_failed')])
      for (let day = 0; day < CI_LOOP_STARTS + 2; day += 1) {
        clock += 24 * 60 * 60_000
        expect(await deliver('failed', failure(SHA, false))).toBe(true)
      }
      expect(runs()).toHaveLength(CI_LOOP_STARTS + 2)
      expect(runs().some((entry) => entry.status.startsWith('skipped_'))).toBe(false)
    })
  })

  // BAD-2052: an agent that answers each failure by pushing a new commit made a new commit each
  // time, which BAD-2031's count (dispatched runs, one commit) never saw.
  describe('a ci_failed rule whose agent pushes a fix that fails again', () => {
    const BRANCH = 'fix/flaky-suite'
    let repo = ''
    let key = 0
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
    /** A commit the agent makes in its worktree. */
    const agentCommit = () => {
      writeFileSync(join(repo, 'fix.txt'), `attempt ${++key}\n`)
      git('add', 'fix.txt')
      git('commit', '-q', '-m', `fix attempt ${key}`)
      return git('rev-parse', 'HEAD')
    }
    const pushedFailure = (headSha: string) => ({
      key: `push-${++key}`,
      actorId: OWNER,
      text: 'Tests: failure',
      ci: { repoId: '777', workflowId: '55', headSha, headBranch: BRANCH }
    })
    /** The latest run's chat starts a worker in the agent's worktree, on a chat of its own if named. */
    const workInRepo = async (runs: () => AutomationRun[], workerChat?: string) => {
      await vi.waitFor(() => expect(runs().at(-1)?.chatSessionId).toBeTruthy())
      const chat = runs().at(-1)?.chatSessionId
      if (!chat || !isOrcaSessionId(chat)) {
        throw new Error('not an Orca session id')
      }
      const worktreeId = `repo-1::${repo}`
      const task = orchestration.tasks.createTask({
        runId: 'run_legacy_local',
        spec: 'Fix the suite'
      })
      const { dispatch } = orchestration.workerStarts.createStartingWorkerDispatch({
        creator: { kind: 'session', orcaSessionId: chat },
        maxDepth: 10,
        taskId: task.id,
        startOptions: { agent: 'claude' }
      })
      if (workerChat && isOrcaSessionId(workerChat)) {
        orchestration.workerAuthority.prepareStartingWorkerAuthority({
          dispatchId: dispatch.id,
          handle: `chat-worker:${workerChat}`,
          paneKey: null,
          processIncarnation: structuredWorkerProcessIncarnation(workerChat),
          worktreeId,
          effects: [],
          setupState: 'none'
        })
        expect(
          orchestration.dispatches.getDispatchContextById(dispatch.id)?.assignee_orca_session_id
        ).toBe(workerChat)
      }
      orchestration.workerStages.recordWorkerStage({
        dispatchId: dispatch.id,
        stage: 'ready',
        worktreeId
      })
      worktrees.set(`id:${worktreeId}`, { branch: BRANCH, path: repo })
    }

    beforeEach(() => {
      repo = mkdtempSync(join(tmpdir(), 'orca-ci-fix-loop-repo-'))
      git('init', '-q', '-b', BRANCH)
      git('config', 'user.email', 'agent@example.invalid')
      git('config', 'user.name', 'Sample Agent')
      git('config', 'commit.gpgsign', 'false')
      writeFileSync(join(repo, 'README.md'), 'sample\n')
      git('add', 'README.md')
      git('commit', '-q', '-m', 'start')
    })
    afterEach(() => {
      removeTreeSync(repo)
    })

    it("holds the rule after three failures in a row on its agent's commits, and a person's commit starts it again", async () => {
      const { deliver, runs } = await setup([rule('failed', 'ci_failed')])
      // A person's commit fails: the rule starts, and its agent works in a worktree.
      expect(await deliver('failed', pushedFailure('c'.repeat(40)))).toBe(true)
      await workInRepo(runs)
      // Three fixes the agent pushes fail in turn: each starts the rule again.
      for (let attempt = 0; attempt < CI_LOOP_STARTS; attempt += 1) {
        expect(await deliver('failed', pushedFailure(agentCommit()))).toBe(true)
        expect(runs().at(-1)?.status.startsWith('skipped_')).toBe(false)
        expect(runs().at(-1)?.event?.ciAgentCommit).toBe(true)
        await workInRepo(runs)
      }
      // The fourth is held, with the reason and one inbox row.
      expect(await deliver('failed', pushedFailure(agentCommit()))).toBe(true)
      expect(runs().at(-1)?.status).toBe('skipped_unavailable')
      expect(runs().at(-1)?.error).toContain(CI_FIX_LOOP_REASON)
      expect(runs().at(-1)?.error).toContain(BRANCH)
      const rows = (await inboxSourceItems()).filter(
        (row) => row.source === 'pr-loop' && row.title.includes('CI failure')
      )
      expect(rows).toHaveLength(1)
      expect(rows[0]?.question).toContain(CI_FIX_LOOP_REASON)
      // The run sees none of the cloud's workflow fields; only the host's own key.
      expect(runs()[0]?.event).not.toHaveProperty('ci')
      expect(runs()[0]?.event?.ciBranch).toBe(`777:55:${BRANCH}`)
      expect(runs()[0]?.event?.ciAgentCommit).toBeUndefined()

      // A commit nobody's run made (a person's) starts it, and the count again.
      expect(await deliver('failed', pushedFailure('d'.repeat(40)))).toBe(true)
      expect(runs().at(-1)?.status.startsWith('skipped_')).toBe(false)
      await workInRepo(runs)
      expect(await deliver('failed', pushedFailure(agentCommit()))).toBe(true)
      expect(runs().at(-1)?.status.startsWith('skipped_')).toBe(false)
    })

    it('starts the count again after the workflow passes on the branch', async () => {
      const { deliver, runs } = await setup([rule('failed', 'ci_failed')])
      expect(await deliver('failed', pushedFailure('c'.repeat(40)))).toBe(true)
      await workInRepo(runs)
      for (let attempt = 0; attempt < CI_LOOP_STARTS; attempt += 1) {
        expect(await deliver('failed', pushedFailure(agentCommit()))).toBe(true)
        await workInRepo(runs)
      }
      // A later run of the workflow on the branch passed (GitHub says so); then a fix fails again.
      clock += 60_000
      lastPass = new Date(clock).toISOString()
      expect(await deliver('failed', pushedFailure(agentCommit()))).toBe(true)
      expect(runs().at(-1)?.status.startsWith('skipped_')).toBe(false)
      expect(runs().filter((entry) => entry.status.startsWith('skipped_'))).toEqual([])
    })

    describe("and works in a worktree of its own from the bot's home folder (BAD-2098)", () => {
      let own = ''
      const skipped = (runs: () => AutomationRun[]) =>
        runs().map((entry) => entry.status.startsWith('skipped_'))
      /** A commit made in the agent's own worktree, which no record of Orca's names. */
      const ownCommit = () => {
        writeFileSync(join(own, 'fix.txt'), `attempt ${++key}\n`)
        git('-C', own, 'add', 'fix.txt')
        git('-C', own, 'commit', '-q', '-m', `fix attempt ${key}`)
        return git('-C', own, 'rev-parse', 'HEAD')
      }
      const shell = (command: string) => ({ name: 'Bash', input: { command }, state: 'completed' })
      const heredocCommit = `git commit -m "$(cat <<'EOF'\nfix the "flaky" suite; again\nEOF\n)"`
      const itemsOf = (calls: object[]) =>
        calls.map((call, sequence) => ({
          itemId: `item-${sequence}`,
          sequence,
          observedAt: clock,
          body: { kind: 'tool-call', ...call }
        }))
      /** The latest run's chat makes these tool calls. */
      const chatRuns = async (runs: () => AutomationRun[], ...calls: object[]) => {
        await vi.waitFor(() => expect(runs().at(-1)?.chatSessionId).toBeTruthy())
        chatCalls.set(runs().at(-1)?.chatSessionId ?? '', itemsOf(calls))
      }

      beforeEach(() => {
        own = join(mkdtempSync(join(tmpdir(), 'orca-ci-fix-loop-own-')), 'fix')
        git('worktree', 'add', '-q', '-b', 'agent-fix', own)
      })
      afterEach(() => {
        removeTreeSync(join(own, '..'))
      })

      it.each([
        [
          'it made with git',
          () => [
            shell(`git -C ${repo} worktree add -b agent-fix ${own} && cd ${own}`),
            shell(`git add -A && ${heredocCommit} && git push`)
          ]
        ],
        [
          'it entered',
          () => [
            {
              name: 'EnterWorktree',
              input: { name: 'fix' },
              state: 'completed',
              output: {
                head: `Created worktree at ${own} on branch agent-fix. The session is now working in the worktree.`
              }
            },
            shell('git commit -qam fix')
          ]
        ],
        ['it names in each command', () => [shell(`git -C "${own}" commit -qam fix`)]]
      ])(
        "holds the rule on commits in a worktree %s, and a person's commit starts it again",
        async (_name, calls) => {
          const { deliver, runs } = await setup([rule('failed', 'ci_failed')])
          expect(await deliver('failed', pushedFailure('c'.repeat(40)))).toBe(true)
          await chatRuns(runs, ...calls())
          for (let attempt = 0; attempt < 3; attempt += 1) {
            expect(await deliver('failed', pushedFailure(ownCommit()))).toBe(true)
            await chatRuns(runs, ...calls())
          }
          expect(await deliver('failed', pushedFailure(ownCommit()))).toBe(true)
          expect(skipped(runs)).toEqual([false, false, false, false, true])
          expect(runs().at(-1)?.error).toContain('CI fix loop limit:')

          // A person's commit, in the checkout the agent's worktree came from.
          expect(await deliver('failed', pushedFailure(agentCommit()))).toBe(true)
          expect(runs().at(-1)?.event).not.toHaveProperty('ciCommitUnknown')
          await chatRuns(runs, ...calls())
          expect(await deliver('failed', pushedFailure(ownCommit()))).toBe(true)
          expect(skipped(runs).slice(5)).toEqual([false, false])
        }
      )

      it('holds the rule on commits in a worktree its chat made with orca worktree create', async () => {
        const { deliver, runs, store } = await setup([rule('failed', 'ci_failed')])
        const made: Record<string, object> = {}
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard reads only a workspace's botOwner.
        vi.spyOn(store, 'getAllWorktreeMeta').mockImplementation(() => made as never)
        const worktreeId = `repo-1::${own}`
        worktrees.set(`id:${worktreeId}`, { branch: 'agent-fix', path: own })
        for (const sha of ['c'.repeat(40), null, null, null]) {
          expect(await deliver('failed', pushedFailure(sha ?? ownCommit()))).toBe(true)
          await vi.waitFor(() => expect(runs().at(-1)?.chatSessionId).toBeTruthy())
          made[worktreeId] = {
            botOwner: { how: 'created', originChatSessionId: runs().at(-1)?.chatSessionId }
          }
        }
        expect(await deliver('failed', pushedFailure(ownCommit()))).toBe(true)
        expect(skipped(runs)).toEqual([false, false, false, false, true])
      })

      it('neither counts nor starts the count again on a run with no known worktree', async () => {
        const { deliver, runs } = await setup([rule('failed', 'ci_failed')])
        const work = () => chatRuns(runs, shell(`cd ${own} && git commit -qam fix`))
        expect(await deliver('failed', pushedFailure('c'.repeat(40)))).toBe(true)
        await work()
        expect(await deliver('failed', pushedFailure(ownCommit()))).toBe(true)
        await work()
        expect(await deliver('failed', pushedFailure(ownCommit()))).toBe(true)
        // This run's chat shows no folder it worked in, and no other run's holds the next commit
        // (BAD-2136), so who made it is not known.
        await chatRuns(runs, shell('ls'))
        expect(await deliver('failed', pushedFailure(agentCommit()))).toBe(true)
        expect(runs().at(-1)?.event?.ciCommitUnknown).toBe(true)
        expect(runs().at(-1)?.event?.ciAgentCommit).toBeUndefined()
        await work()
        // The third agent commit in a row still starts the rule; the one after it is held.
        expect(await deliver('failed', pushedFailure(ownCommit()))).toBe(true)
        await work()
        expect(await deliver('failed', pushedFailure(ownCommit()))).toBe(true)
        expect(skipped(runs)).toEqual([false, false, false, false, false, true])
      })

      // BAD-2136: a commit any run on this host made counts for every ci_failed rule on the branch.
      describe('and another run made the commit (BAD-2136)', () => {
        const PR = { repoId: '777', number: 1, headRef: 'docs', headSha: 'e'.repeat(40) }
        const inOwn = () => shell(`cd ${own} && git commit -qam fix`)

        it("holds both of two rules whose agents push in turn, and a person's commit starts both again", async () => {
          const { deliver, runs, another } = await setup([rule('failed', 'ci_failed')])
          const second = another('Fix the suite too', [rule('failed-too', 'ci_failed')])
          /** One failed commit, delivered to both rules; each one's agent then works where it does. */
          const fails = async (sha: string) => {
            expect(await deliver('failed', pushedFailure(sha))).toBe(true)
            expect(await deliver('failed-too', pushedFailure(sha), second.id)).toBe(true)
            if (!skipped(runs).at(-1)) {
              await workInRepo(runs)
              await chatRuns(second.runs, inOwn())
            }
          }
          await fails('c'.repeat(40))
          for (const commit of [agentCommit, ownCommit, agentCommit, ownCommit]) {
            await fails(commit())
          }
          const held = [false, false, false, false, true]
          expect(skipped(runs)).toEqual(held)
          expect(skipped(second.runs)).toEqual(held)
          expect(runs().at(-1)?.error).toContain('CI fix loop limit: 3 failed runs')

          await fails('d'.repeat(40))
          for (const one of [runs, second.runs]) {
            expect(skipped(one).at(-1)).toBe(false)
            expect(one().at(-1)?.event).not.toHaveProperty('ciAgentCommit')
          }
        })

        it('counts a commit an earlier, slower run made after a newer one started, also once its worktree is gone', async () => {
          const { deliver, runs } = await setup([rule('failed', 'ci_failed')])
          expect(await deliver('failed', pushedFailure('c'.repeat(40)))).toBe(true)
          await chatRuns(runs, inOwn())
          const slow = runs().at(-1)!
          expect(await deliver('failed', pushedFailure('d'.repeat(40)))).toBe(true)
          await workInRepo(runs)
          expect(await deliver('failed', pushedFailure(ownCommit()))).toBe(true)
          expect(runs().at(-1)?.event?.ciAgentCommit).toBe(true)
          await workInRepo(runs)

          const sha = ownCommit()
          const observe = forkObserveCiRunCalls(() => {})
          const items = chatCalls.get(slow.chatSessionId!)
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only the published items.
          observe(slow.chatSessionId!, {} as never, { publication: { items } } as never)
          await vi.waitFor(async () =>
            expect((await ciRunCommitsOf(slow.id))?.commits).toContain(sha)
          )
          git('worktree', 'remove', '--force', own)
          expect(await deliver('failed', pushedFailure(sha))).toBe(true)
          expect(runs().at(-1)?.event?.ciAgentCommit).toBe(true)
        })

        it("counts what a run of any automation committed, and not a person's commit in the checkout it was started in", async () => {
          const { deliver, runs, another, store } = await setup([rule('failed', 'ci_failed')])
          const daily = another('Tidy the docs', [rule('opened', 'pr_opened')])
          const opened = { key: 'pr-1', actorId: MEMBER, subject: 'acme/web#1', pr: PR }
          expect(await deliver('opened', opened, daily.id)).toBe(true)
          await chatRuns(daily.runs, inOwn())
          // The run was started in the checkout a person works in.
          const checkout = `repo-1::${repo}`
          worktrees.set(`id:${checkout}`, { branch: BRANCH, path: repo })
          const listed = store.listAutomationRuns.bind(store)
          vi.spyOn(store, 'listAutomationRuns').mockImplementation((id) =>
            listed(id).map((run) =>
              run.automationId === daily.id ? { ...run, workspaceId: checkout } : run
            )
          )

          expect(await deliver('failed', pushedFailure(ownCommit()))).toBe(true)
          expect(runs().at(-1)?.event?.ciAgentCommit).toBe(true)
          await chatRuns(runs, inOwn())
          expect(await deliver('failed', pushedFailure(agentCommit()))).toBe(true)
          expect(runs().at(-1)?.event).not.toHaveProperty('ciAgentCommit')
          expect(runs().at(-1)?.event).not.toHaveProperty('ciCommitUnknown')
        })
      })

      // BAD-2118: the commits are noted as the chat's calls are journalled, before it cleans up.
      describe('and its worktree is gone, or is a worker of its own (BAD-2118)', () => {
        const chatOf = (runs: () => AutomationRun[]) => runs().at(-1)!.chatSessionId!
        /** The host journals the chat's calls, as the assembly's committed row hook sees them. */
        const journalled = async (runs: () => AutomationRun[], chat: string, sha: string) => {
          const observe = forkObserveCiRunCalls(() => {})
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only the published items.
          observe(chat, {} as never, { publication: { items: chatCalls.get(chat) } } as never)
          const run = runs().at(-1)!.id
          await vi.waitFor(async () => expect((await ciRunCommitsOf(run))?.commits).toContain(sha))
        }
        const newWorktree = () => git('worktree', 'add', '-q', '-B', 'agent-fix', own)
        const removeWorktree = () => git('worktree', 'remove', '--force', own)

        it("holds a rule whose runs remove their worktree, over a restart, and a person's commit starts it again", async () => {
          const { deliver, runs } = await setup([rule('failed', 'ci_failed')])
          /** The run commits in its worktree, pushes and removes it; the commit it pushed. */
          const commitAndCleanUp = async () => {
            await chatRuns(runs, shell(`cd ${own} && git commit -qam fix && git push`))
            const sha = ownCommit()
            await journalled(runs, chatOf(runs), sha)
            removeWorktree()
            ciRunCommits.reopenForTests()
            return sha
          }
          expect(await deliver('failed', pushedFailure('c'.repeat(40)))).toBe(true)
          for (let attempt = 0; attempt < 3; attempt += 1) {
            expect(await deliver('failed', pushedFailure(await commitAndCleanUp()))).toBe(true)
            expect(runs().at(-1)?.event?.ciAgentCommit).toBe(true)
            newWorktree()
          }
          expect(await deliver('failed', pushedFailure(await commitAndCleanUp()))).toBe(true)
          expect(skipped(runs)).toEqual([false, false, false, false, true])

          // A person's commit, which the repository the worktree belonged to does not hold.
          expect(await deliver('failed', pushedFailure('d'.repeat(40)))).toBe(true)
          expect(runs().at(-1)?.event).not.toHaveProperty('ciCommitUnknown')
          expect(skipped(runs).at(-1)).toBe(false)
          newWorktree()
          expect(await deliver('failed', pushedFailure(await commitAndCleanUp()))).toBe(true)
          expect(skipped(runs).at(-1)).toBe(false)
        })

        it('holds a rule whose worker commits in a worktree it made itself', async () => {
          const { deliver, runs } = await setup([rule('failed', 'ci_failed')])
          const work = async () => {
            const worker = randomUUID()
            await workInRepo(runs, worker)
            chatCalls.set(
              worker,
              itemsOf([shell(`git worktree add ${own} && cd ${own}`), shell('git commit -qam fix')])
            )
          }
          expect(await deliver('failed', pushedFailure('c'.repeat(40)))).toBe(true)
          for (let attempt = 0; attempt < 3; attempt += 1) {
            await work()
            expect(await deliver('failed', pushedFailure(ownCommit()))).toBe(true)
            expect(runs().at(-1)?.event?.ciAgentCommit).toBe(true)
          }
          await work()
          expect(await deliver('failed', pushedFailure(ownCommit()))).toBe(true)
          expect(skipped(runs)).toEqual([false, false, false, false, true])
          // A person's commit starts it again.
          expect(await deliver('failed', pushedFailure('d'.repeat(40)))).toBe(true)
          expect(skipped(runs).at(-1)).toBe(false)
        })

        it('holds a rule whose runs stay unknown after nine starts, says so, and a pass starts it again', async () => {
          const { deliver, runs } = await setup([rule('failed', 'ci_failed')])
          expect(await deliver('failed', pushedFailure('c'.repeat(40)))).toBe(true)
          for (let attempt = 0; attempt < 10; attempt += 1) {
            await chatRuns(runs, shell('ls'))
            expect(await deliver('failed', pushedFailure(ownCommit()))).toBe(true)
          }
          expect(skipped(runs)).toEqual([...Array.from({ length: 10 }, () => false), true])
          expect(runs().at(-2)?.event?.ciCommitUnknown).toBe(true)
          expect(runs().at(-1)?.error).toContain('CI fix loop limit: 9 failed runs')
          expect(runs().at(-1)?.error).toContain('could not tell who made this commit')
          const rows = (await inboxSourceItems()).filter((row) => row.source === 'pr-loop')
          expect(rows).toHaveLength(1)

          clock += 60_000
          lastPass = new Date(clock).toISOString()
          expect(await deliver('failed', pushedFailure(ownCommit()))).toBe(true)
          expect(skipped(runs).at(-1)).toBe(false)
        })
      })
    })

    describe('and syncs with the branch before each push', () => {
      let remote = ''
      let person = ''
      const inDir = (cwd: string, ...args: string[]) =>
        execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
      /** A commit a person pushes to the branch from their own clone. */
      const personPush = () => {
        inDir(person, 'pull', '-q', '--ff-only', 'origin', BRANCH)
        writeFileSync(join(person, 'person.txt'), `change ${++key}\n`)
        inDir(person, 'add', 'person.txt')
        inDir(person, 'commit', '-q', '-m', `person change ${key}`)
        inDir(person, 'push', '-q', 'origin', BRANCH)
        return inDir(person, 'rev-parse', 'HEAD')
      }
      const push = () => {
        git('push', '-q', 'origin', BRANCH)
        return git('rev-parse', 'HEAD')
      }

      beforeEach(() => {
        remote = mkdtempSync(join(tmpdir(), 'orca-ci-fix-loop-remote-'))
        person = mkdtempSync(join(tmpdir(), 'orca-ci-fix-loop-person-'))
        inDir(remote, 'init', '-q', '--bare', '-b', BRANCH)
        git('remote', 'add', 'origin', remote)
        push()
        inDir(person, 'clone', '-q', remote, '.')
        // The same git identity as the agent's: only where a commit was made tells them apart.
        inDir(person, 'config', 'user.email', 'agent@example.invalid')
        inDir(person, 'config', 'user.name', 'Sample Agent')
        inDir(person, 'config', 'commit.gpgsign', 'false')
      })
      afterEach(() => {
        removeTreeSync(remote)
        removeTreeSync(person)
      })

      const pullMerge = () => git('pull', '-q', '--no-rebase', '--no-edit', 'origin', BRANCH)
      const pullRebase = () => git('pull', '-q', '--rebase', 'origin', BRANCH)
      const fetchMerge = () => {
        git('fetch', '-q', 'origin')
        git('merge', '-q', '--no-edit', `origin/${BRANCH}`)
      }
      const fetchRebase = () => {
        git('fetch', '-q', 'origin')
        git('rebase', '-q', `origin/${BRANCH}`)
      }
      const pullForward = () => git('pull', '-q', '--ff-only', 'origin', BRANCH)

      it.each([
        ['git pull', pullMerge, pullForward],
        ['git pull --rebase', pullRebase, pullRebase],
        ['git merge', fetchMerge, fetchMerge],
        ['git rebase', fetchRebase, fetchRebase]
      ])(
        "holds the rule when its agent runs %s before each push, and a person's commit it only moved to starts it again",
        async (_name, sync, moveTo) => {
          const { deliver, runs } = await setup([rule('failed', 'ci_failed')])
          const statuses = () => runs().map((entry) => entry.status.startsWith('skipped_'))
          /** The agent fixes and syncs with what landed meanwhile; its tip is one git made there. */
          const syncedFix = () => {
            personPush()
            const fix = agentCommit()
            sync()
            const tip = push()
            expect(tip).not.toBe(fix)
            return tip
          }
          expect(await deliver('failed', pushedFailure(personPush()))).toBe(true)
          await workInRepo(runs)
          for (let attempt = 0; attempt < 3; attempt += 1) {
            expect(await deliver('failed', pushedFailure(syncedFix()))).toBe(true)
            await workInRepo(runs)
          }
          expect(await deliver('failed', pushedFailure(syncedFix()))).toBe(true)
          expect(statuses()).toEqual([false, false, false, false, true])
          expect(runs().at(-1)?.status).toBe('skipped_unavailable')
          expect(runs().at(-1)?.error).toContain('CI fix loop limit:')

          // A person's commit fails, and the agent's worktree only moved to it.
          const theirs = personPush()
          moveTo()
          expect(git('rev-parse', 'HEAD')).toBe(theirs)
          expect(await deliver('failed', pushedFailure(theirs))).toBe(true)
          expect(runs().at(-1)?.event?.ciAgentCommit).toBeUndefined()
          await workInRepo(runs)
          for (let attempt = 0; attempt < 3; attempt += 1) {
            expect(await deliver('failed', pushedFailure(syncedFix()))).toBe(true)
            await workInRepo(runs)
          }
          expect(await deliver('failed', pushedFailure(syncedFix()))).toBe(true)
          expect(statuses().slice(5)).toEqual([false, false, false, false, true])
        }
      )
    })
  })
})
