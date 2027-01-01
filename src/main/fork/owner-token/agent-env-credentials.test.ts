// BAD-2259, BAD-2309, BAD-2362: with the owner token and Orca's own credentials set where Orca starts, nothing an
// agent runs in, writes or reads the output of finds them: a chat, a terminal, a done check, an
// automation's precheck, a workspace hook, the goal judge, the idle classifier, a notify command, a snooze
// command and a Git hook. The real runners print what their command got.
import { once } from 'node:events'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readIdleRecoverySettings } from '#shared/fork/idle-recovery-settings'
import { runAutomationPrecheck } from '../../automations/dispatch/precheck-runner'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { gitSpawnAfterWindowsEnvironmentReady } from '../../git/command-runner/git-spawn'
import { buildInheritedLocalPtyEnvironment } from '../../providers/local-pty/local-pty-spawn-environment'
import { structuredAgentBaseEnvironment } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import { runHook } from '../../workspace-hooks/hooks'
import { localCheckRunner } from '../completion-contract/check-runner'
import { runGoalJudge } from '../goal-loop/goal-judge'
import { classifyIdleRecoveryEnding } from '../idle-recovery/idle-recovery-classifier'
import { sendForkNotifyTargets } from '../idle-recovery/idle-recovery-notify'
import { runForkSnoozeCommand } from '../snooze/snooze-settle'

const HIDDEN = {
  ORCA_OWNER_TOKEN: 'orcaown_dummy',
  ORCA_CLOUD_AUTH_TOKEN: 'cloud-dummy',
  ORCA_GITEA_TOKEN: 'gitea-dummy'
}
// A host signed in by token only, with no saved login: its agents have nothing else to sign in with.
const KEPT = {
  GH_TOKEN: 'gh-dummy',
  CLAUDE_CODE_OAUTH_TOKEN: 'claude-dummy',
  SAMPLE_USER_VARIABLE: 'sample'
}
const NAMES = [...Object.keys(HIDDEN), ...Object.keys(KEPT)]

let dir: string
let command: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fork-agent-env-'))
  const script = join(dir, 'print-env.cjs')
  writeFileSync(
    script,
    `const seen = {}; for (const name of [...${JSON.stringify(NAMES)}, ...process.argv.slice(2)]) if (name in process.env) seen[name] = process.env[name]; console.log('SEEN' + JSON.stringify(seen))`
  )
  command = `"${process.execPath}" "${script}"`
  for (const [name, value] of Object.entries({ ...HIDDEN, ...KEPT })) {
    vi.stubEnv(name, value)
  }
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

const printed = (output: string): unknown => JSON.parse(/SEEN(\{.*\})/u.exec(output)?.[1] ?? 'null')
const named = (env: NodeJS.ProcessEnv): unknown =>
  Object.fromEntries(NAMES.filter((name) => name in env).map((name) => [name, env[name]]))

it('a done check', async () => {
  const run = await localCheckRunner({ cwd: dir, connectionId: null }, command, 30_000)
  expect(printed(run.output), run.output).toEqual(KEPT)
})

it("an automation's precheck, which still gets the variables named for it", async () => {
  const run = await runAutomationPrecheck({
    precheck: { command, timeoutSeconds: 30 },
    target: { type: 'local', cwd: dir },
    env: { SAMPLE_USER_VARIABLE: 'for this precheck' }
  })
  expect(printed(run.stdout), JSON.stringify(run)).toEqual({
    ...KEPT,
    SAMPLE_USER_VARIABLE: 'for this precheck'
  })
})

it('a workspace hook', async () => {
  const run = await runHook(
    'setup',
    dir,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only the repo's path and name.
    { id: 'repo-sample', path: dir, displayName: 'Sample', badgeColor: '', addedAt: 0 } as never,
    dir,
    undefined,
    { hooks: { scripts: { setup: command } } }
  )
  expect(printed(run.output), run.output).toEqual(KEPT)
})

it('a chat and a terminal', () => {
  const shellEnv = { ...process.env }
  for (const inheritAll of [true, false]) {
    const chat = structuredAgentBaseEnvironment({ shellEnv, policy: { inheritAll, names: [] } })
    expect(named(chat), `inheritAll ${inheritAll}`).toEqual(KEPT)
  }
  expect(named(buildInheritedLocalPtyEnvironment(undefined))).toEqual(KEPT)
})

/** What a command printed that keeps its output to itself: its standard output goes to a file. */
const kept = (alsoPrint = ''): { command: string; read: () => unknown } => {
  const file = join(dir, 'seen.txt')
  return {
    command: `${command} ${alsoPrint} > "${file}"`,
    read: () => printed(readFileSync(file, 'utf8'))
  }
}

it('the goal judge', async () => {
  const judge = kept()
  await runGoalJudge(judge.command, 'The checks pass.', 'Done.', { timeoutMs: 30_000 })
  expect(judge.read()).toEqual(KEPT)
})

it('the idle classifier', async () => {
  const classifier = kept()
  await classifyIdleRecoveryEnding(
    {
      version: 1,
      chat: { id: 'chat-1', kind: 'chat', agent: 'claude', cwd: dir, title: 'Sample' },
      request_source: 'user',
      role: 'standalone',
      last_user_request: 'Run the checks.',
      last_assistant_message: 'I will run them next.',
      idle_seconds: 60,
      background_pending: false,
      scheduled_wake: false,
      wakes_this_turn: 0,
      max_wakes: 2
    },
    readIdleRecoverySettings({
      forkIdleSweepMode: 'wake',
      forkIdleSweepClassifierCommand: classifier.command,
      forkIdleSweepClassifierTimeoutSeconds: 30
    })
  )
  expect(classifier.read()).toEqual(KEPT)
})

it('the notify command', async () => {
  const notify = kept('PATH')
  await sendForkNotifyTargets({
    logTag: 'sample',
    desktop: null,
    webhookUrl: null,
    command: notify.command,
    payload: () => '{}'
  })
  expect(notify.read()).toEqual({ ...KEPT, PATH: process.env.PATH })
})

it('the snooze command, which still gets its own variables', async () => {
  const snooze = kept('PATH')
  await runForkSnoozeCommand(snooze.command, {
    cwd: dir,
    env: { SAMPLE_USER_VARIABLE: 'for this snooze' },
    payload: '{}',
    timeoutMs: 30_000
  })
  expect(snooze.read()).toEqual({
    ...KEPT,
    SAMPLE_USER_VARIABLE: 'for this snooze',
    PATH: process.env.PATH
  })
})

it('a Git hook, from each way Orca starts Git', async () => {
  const hook = kept()
  const git = (args: string[], env?: NodeJS.ProcessEnv) =>
    gitExecFileAsync(args, { cwd: dir, ...(env ? { env } : {}) })
  await git(['init', '-q'])
  const identity = ['-c', 'user.name=Sample', '-c', 'user.email=sample@example.test']
  await git([...identity, '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'a'])
  const path = join(dir, '.git', 'hooks', 'post-checkout')
  writeFileSync(path, `#!/bin/sh\n${hook.command.replaceAll('\\', '/')}\n`)
  chmodSync(path, 0o755)
  const seen = async (start: () => Promise<unknown>): Promise<unknown> => {
    rmSync(join(dir, 'seen.txt'), { force: true })
    await start()
    return hook.read()
  }
  expect(await seen(() => git(['checkout', '-q', '-b', 'one']))).toEqual(KEPT)
  expect(await seen(() => git(['checkout', '-q', '-b', 'two'], { ...process.env }))).toEqual(KEPT)
  const spawned = async (): Promise<void> => {
    const child = await gitSpawnAfterWindowsEnvironmentReady(['checkout', '-q', '-b', 'three'], {
      cwd: dir,
      stdio: 'ignore'
    })
    await once(child, 'close')
  }
  expect(await seen(spawned)).toEqual(KEPT)
})
