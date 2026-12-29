// BAD-1228: a worker takes its coordinator chat's MCP profile unless the start names another,
// through the hook worker-start and a follow-up run (`forkTaskProfileStart`).
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forkTaskProfileStart } from '../agent-profiles/agent-profile-task-launch'
import { currentForkMcpLaunchScope, runInForkMcpLaunchScope } from './mcp-launch-scope'
import { withForkMcpLaunchScope } from './mcp-dispatch-scope'
import {
  installForkMcpProfiles,
  noteForkMcpNewChat,
  uninstallForkMcpProfilesForTests
} from './mcp-profiles-service'
import { withFlatParts } from '../flat-runtime.test-fixture'

vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => null
}))

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'fork-mcp-coordinator-'))
  await installForkMcpProfiles({
    readSettings: () => ({
      forkMcpProfiles: [{ name: 'lean', mode: 'allow', servers: ['notes'] }],
      forkMcpDefaultInteractive: 'none'
    }),
    dataFolder: join(root, 'data'),
    chatStateFile: null
  })
  // The coordinator chat, started with --mcp-profile lean.
  runInForkMcpLaunchScope({ kind: 'interactive', profile: 'lean' }, () =>
    noteForkMcpNewChat('coordinator-chat', 'claude')
  )
  // A chat that only took the interactive default.
  runInForkMcpLaunchScope({ kind: 'interactive' }, () => noteForkMcpNewChat('plain-chat', 'claude'))
})

afterEach(async () => {
  uninstallForkMcpProfilesForTests()
  await rm(root, { recursive: true, force: true })
})

const caller = (sessionId: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the session caller fields the hook reads.
  ({ sessionId, orcaSessionId: sessionId }) as never

/** Runs a worker start the way the dispatcher does, and returns the MCP scope it started in. */
function workerStart(params: Record<string, string>, from: unknown) {
  const start = forkTaskProfileStart(async () => currentForkMcpLaunchScope())
  return withForkMcpLaunchScope({ request: { method: 'orchestration.workerStart', params } }, () =>
    start(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start params the hook reads.
      params as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no Task is continued, so the db is never read.
      {
        runtime: withFlatParts({ getOrchestrationDb: () => ({}) }),
        orchestrationCaller: from
      } as never
    )
  )
}

describe('a worker started by a coordinator chat with an MCP profile', () => {
  it("runs with the coordinator's profile when the start names none", async () => {
    await expect(workerStart({ agent: 'codex' }, caller('coordinator-chat'))).resolves.toEqual({
      kind: 'worker',
      profile: 'lean'
    })
  })

  it('runs with the profile the start names instead', async () => {
    await expect(
      workerStart({ agent: 'claude', forkMcpProfile: 'all' }, caller('coordinator-chat'))
    ).resolves.toEqual({ kind: 'worker', profile: 'all' })
  })

  it('takes nothing from a coordinator whose profile only came from a default, or for --terminal', async () => {
    await expect(workerStart({ agent: 'claude' }, caller('plain-chat'))).resolves.toEqual({
      kind: 'worker'
    })
    await expect(
      workerStart({ agent: 'claude', terminal: 'term_1' }, caller('coordinator-chat'))
    ).resolves.toEqual({ kind: 'worker' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a paired Orca's caller.
    const peer = { kind: 'peer' } as never
    await expect(workerStart({ agent: 'claude' }, peer)).resolves.toEqual({ kind: 'worker' })
  })

  it('refuses an agent the profile cannot narrow, naming where the profile came from', async () => {
    await expect(workerStart({ agent: 'cursor' }, caller('coordinator-chat'))).rejects.toThrow(
      /takes its coordinator's MCP profile "lean".*cursor loads its own MCP config/
    )
  })
})
