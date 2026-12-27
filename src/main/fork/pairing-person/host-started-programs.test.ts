// BAD-1863: the walk up from the orca CLI ended as a person at this host's own process, so an orca
// owner command in an automation's precheck, a git hook of a commit the host runs or a setup script
// went at once. Here the test process is the host: the real precheck runner, a real `git commit` and
// the real setup hook runner start a shell that runs a stand-in CLI, which connects to the real
// runtime socket and calls an owner method through the admission, the dispatcher and
// forkRequireOwnerPerson.
import { execFile, type ChildProcess } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { defineMethod } from '../../runtime/rpc/core'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { readRuntimeMetadata } from '../../runtime/rpc/server/runtime-metadata'
import { runAutomationRequestPrecheck } from '../../automations/dispatch/automation-dispatch-request'
import type { Store } from '../../persistence/loading-store/store'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationMaker } from '../../../shared/fork/automation-maker'
import { runHook } from '../../workspace-hooks/hooks'
import { makeHookTestRepo } from '../../workspace-hooks/hooks-test-fixtures'
import { pairingCallerReportParams } from '../../../shared/fork/pairing-caller-report-params'
import { PAIRING_AGENT_ENV_MARKERS } from '../../../shared/fork/pairing-person'
import { forkPrecheckMayBeBot } from './host-started-programs'
import { forkRequireOwnerPerson } from './pairing-person-rpc'
import { setForkPairingPersonConfirm, type PairingPersonAsk } from './pairing-person-gate'
import { forkCallerProcessAgent, setForkCallerProcessRead } from './caller-process-tree'
import { STAND_IN_COMMAND, standInCliEnv } from './socket-cli-stand-in.test-fixture'

const posix = process.platform === 'linux' || process.platform === 'darwin'

const METHODS = [
  ...STATUS_METHODS,
  defineMethod({
    name: 'test.ownerOnly',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: z.object(pairingCallerReportParams()),
    handler: async (params, ctx) => {
      await forkRequireOwnerPerson(ctx, 'resume-all', params, 'Test.')
      return { done: true }
    }
  }),
  // A read: no person check, as `orca automations list` or `orca status`.
  defineMethod({
    name: 'test.read',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async () => ({ read: true })
  })
]

let userDataPath: string
let workDir: string
let server: OrcaRuntimeRpcServer
const children: ChildProcess[] = []

beforeEach(async () => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-host-started-'))
  workDir = mkdtempSync(join(tmpdir(), 'orca-host-started-work-'))
  server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    methods: METHODS,
    userDataPath,
    enableWebSocket: false
  })
  await server.start()
  // The test itself may run inside an agent: every call below reports no marker.
  for (const name of [...PAIRING_AGENT_ENV_MARKERS, 'ORCA_TERMINAL_HANDLE']) {
    vi.stubEnv(name, '')
  }
})

afterEach(async () => {
  setForkPairingPersonConfirm(null)
  setForkCallerProcessRead(null)
  vi.unstubAllEnvs()
  for (const child of children.splice(0)) {
    child.kill('SIGKILL')
  }
  await server.stop()
  rmSync(userDataPath, { recursive: true, force: true })
  rmSync(workDir, { recursive: true, force: true })
})

/** Puts the stand-in CLI's request in this process's environment, which the shells inherit. */
function standInRequest(method: string): Record<string, string> {
  const { transports, authToken } = readRuntimeMetadata(userDataPath)!
  const env = standInCliEnv(transports[0]!.endpoint, { id: method, authToken, method, params: {} })
  for (const [key, value] of Object.entries(env)) {
    vi.stubEnv(key, value)
  }
  return env
}

const AGENT: AutomationMaker = { kind: 'agent', bot: 'Sample Bot', machine: { kind: 'this' } }

/** Runs the precheck of a scheduled run of an automation `maker` made, as the dispatch does. */
async function precheck(method: string, maker: AutomationMaker, editedBy?: AutomationMaker) {
  standInRequest(method)
  const automation = {
    id: 'auto-1',
    name: 'Nightly tidy',
    executionTargetType: 'local',
    executionTargetId: 'local',
    precheck: { command: STAND_IN_COMMAND, timeoutSeconds: 20 },
    forkMaker: maker,
    ...(editedBy ? { forkEditedBy: editedBy } : {})
  } as unknown as Automation
  const store = {
    listAutomations: () => [automation],
    listAutomationRuns: () => [{ id: 'run-1', trigger: 'scheduled' }]
  } as unknown as Store
  const target = (() => ({ ok: true, cwd: workDir })) as never
  const result = await runAutomationRequestPrecheck(
    store,
    'auto-1',
    'run-1',
    target,
    new AbortController().signal
  )
  return JSON.parse(result!.stdout) as Record<string, unknown>
}

const refusal = (response: Record<string, unknown>) =>
  (response.error as { message?: string } | undefined)?.message ?? ''

describe.runIf(posix)('an orca owner command in a program this host starts', () => {
  it("in the precheck of an agent's automation is refused with no window", async () => {
    const response = await precheck('test.ownerOnly', AGENT)
    expect(response.ok).toBe(false)
    expect(refusal(response)).toMatch(
      /^Refused: .*the orca CLI run by the precheck of An automation "Nightly tidy" that bot "Sample Bot" \(an agent, not your owner\) created/
    )
  })

  it('asks the person in the window for it, and goes on their yes', async () => {
    const asks: PairingPersonAsk[] = []
    setForkPairingPersonConfirm(async (ask) => {
      asks.push(ask)
      return true
    })
    expect(await precheck('test.ownerOnly', AGENT)).toMatchObject({
      ok: true,
      result: { done: true }
    })
    expect(asks[0]!.askedBy).toMatch(/the precheck of An automation "Nightly tidy"/)
  })

  it("in the precheck of the owner's automation goes at once", async () => {
    expect(await precheck('test.ownerOnly', { kind: 'owner' })).toMatchObject({
      ok: true,
      result: { done: true }
    })
  })

  it("in the owner's automation an agent's allowed edit changed is the agent's", async () => {
    const response = await precheck('test.ownerOnly', { kind: 'owner' }, AGENT)
    expect(refusal(response)).toMatch(/the precheck of An automation "Nightly tidy" that bot/)
  })

  it("a read in an agent's precheck still works", async () => {
    expect(await precheck('test.read', AGENT)).toMatchObject({ ok: true, result: { read: true } })
  })

  it('in a git hook of a commit the host runs is refused with no window', async () => {
    const env = standInRequest('test.ownerOnly')
    const git = (...args: string[]) =>
      new Promise<string>((resolve) =>
        execFile(
          'git',
          ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=hooks', ...args],
          {
            cwd: workDir,
            env: {
              ...process.env,
              ...env,
              GIT_AUTHOR_NAME: 'Sample',
              GIT_AUTHOR_EMAIL: 'sample@example.invalid',
              GIT_COMMITTER_NAME: 'Sample',
              GIT_COMMITTER_EMAIL: 'sample@example.invalid'
            }
          },
          (_error, stdout, stderr) => resolve(`${stdout}${stderr}`)
        )
      )
    await git('init', '-q')
    const hook = join(workDir, 'hooks', 'pre-commit')
    mkdirSync(join(workDir, 'hooks'))
    writeFileSync(hook, `#!/bin/sh\n${STAND_IN_COMMAND} >&2\nexit 1\n`)
    chmodSync(hook, 0o755)
    const output = await git('commit', '-q', '--allow-empty', '-m', 'x')
    expect(output).toMatch(
      /"ok":false.*the orca CLI run by a program this host started itself \(process \d+\)/
    )
  })

  it('in a setup script the host runs is refused with no window', async () => {
    standInRequest('test.ownerOnly')
    const result = await runHook('setup', workDir, makeHookTestRepo(), undefined, undefined, {
      hooks: { scripts: { setup: STAND_IN_COMMAND } } as never
    })
    expect(result.output).toMatch(
      /"ok":false.*the orca CLI run by a program this host started itself/
    )
  })
})

// BAD-2108: upstream v1.4.323 runs a bot automation's precheck with the bot's chat as its session.
describe("a bot automation's precheck", () => {
  const made = (forkMaker: AutomationMaker | undefined, forkEditedBy?: AutomationMaker) =>
    forkPrecheckMayBeBot({ name: 'Nightly tidy', forkMaker, forkEditedBy }, 'bot-1')

  it('runs as the bot only when the bot itself or its owner made the automation', () => {
    expect(made({ kind: 'owner' })).toBe(true)
    expect(made({ kind: 'agent', botId: 'bot-1' })).toBe(true)
    expect(made({ kind: 'agent', botId: 'bot-2' })).toBe(false)
    expect(made({ kind: 'agent', session: 'chat-1' })).toBe(false)
    expect(made({ kind: 'plugin', name: 'Sample' })).toBe(false)
    expect(made(undefined)).toBe(false)
    expect(made({ kind: 'owner' }, { kind: 'agent', botId: 'bot-2' })).toBe(false)
  })
})

describe('the walk ends at this host', () => {
  it("a terminal program the host opened is a person's; the host's own shell is not", async () => {
    const host = process.pid
    const rows = (between: string) =>
      new Map([
        [5000, { ppid: 5001, command: 'node /opt/orca/cli.js resume-all' }],
        [5001, { ppid: 5002, command: 'bash', executable: 'bash' }],
        [5002, { ppid: host, command: between, executable: between.split(' ')[0]! }]
      ])
    let table = rows('xterm -e bash')
    setForkCallerProcessRead(async (pid) => table.get(pid) ?? null)
    expect(await forkCallerProcessAgent(5000)).toBeNull()
    table = rows('sh -c hook')
    expect(await forkCallerProcessAgent(5000)).toMatch(
      /run by a program this host started itself \(process 5002\)/
    )
  })
})
