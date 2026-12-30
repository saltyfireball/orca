// BAD-2272: the fork's refusals keep their codes on the way to a caller. Real refusals go through the
// real dispatcher and its error mapping, and every code in the fork's own folders is looked up there.
import { globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../shared/app-lifecycle/app-environment', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  getAppEnvironment: () => ({
    getPath: () => paths.userData,
    getAppPath: () => paths.userData,
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }),
  hasAppEnvironment: () => true
}))

import { withGitHubSourceDeadline } from '#shared/fork/github-source-deadline'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { defineMethod, type RpcAnyMethodDeclaration } from '../../runtime/rpc/core'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { FORK_PAUSE_ALL_METHODS } from '../../runtime/rpc/methods/fork/fork-pause-all'
import { FORK_WORKER_CLEANUP_METHODS } from '../../runtime/rpc/methods/fork/fork-worker-cleanup'
import { mapRuntimeError } from '../../runtime/rpc/responses/rpc-response'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from '../pause-all/pause-all-state'
import { forkRefuseTerminalWorkerWhilePaused } from '../pause-all/pause-all-terminal-worker-start'
import { serviceReplyAddress } from '../service-reply/service-reply-route'
import { FORK_RPC_ERROR_CODES } from './fork-rpc-error-codes'
import { thrownErrorCodes } from './thrown-error-codes.test-support'

beforeEach(() => {
  paths.userData = mkdtempSync(join(tmpdir(), 'orca-fork-rpc-codes-'))
})
afterEach(() => {
  resetForkPauseAllCacheForTests()
  vi.restoreAllMocks()
  rmSync(paths.userData, { recursive: true, force: true })
})

/** A method whose handler is the fork's own refusing step, where the real one needs a whole host. */
const refusing = (run: () => unknown): RpcAnyMethodDeclaration =>
  defineMethod({
    name: 'fork.testRefusal',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async () => run()
  })

async function refusal(
  runtime: OrcaRuntimeService,
  methods: readonly RpcAnyMethodDeclaration[],
  method: string,
  params?: unknown
): Promise<{ code: string; message: string; data?: unknown }> {
  const reply = await new RpcDispatcher({ runtime, methods }).dispatch(
    { id: '1', authToken: 't', method, params },
    { caller: { kind: 'local-cli' }, forkSocketCallerPid: null }
  )
  if (reply.ok) {
    throw new Error(`${method} was not refused`)
  }
  return JSON.parse(JSON.stringify(reply.error))
}

it("hands a caller each refusal's own code, with only the data it had", async () => {
  const runtime = new OrcaRuntimeService()
  // A caller with no process id is an agent speaking the RPC by hand, and no window is there to ask in.
  const person = await refusal(runtime, FORK_PAUSE_ALL_METHODS, 'fork.pauseAll.set', {
    engaged: false
  })
  expect(person).toEqual({
    code: 'pairing_needs_person',
    message: expect.stringContaining('needs a person')
  })
  expect(
    await refusal(runtime, FORK_WORKER_CLEANUP_METHODS, 'fork.workerCleanup.botHomes', {
      installationId: 'install-1',
      homes: []
    })
  ).toEqual({
    code: 'fork_bot_homes_refused',
    message: expect.stringContaining('only from a paired computer')
  })

  await writeForkPauseAll(true, { by: 'cli' })
  const paused = refusing(() => forkRefuseTerminalWorkerWhilePaused(false))
  expect(await refusal(runtime, [paused], 'fork.testRefusal')).toEqual({
    code: 'paused_by_pause_all',
    message: expect.stringContaining('orca resume-all'),
    data: { effectsApplied: false }
  })

  const asked = { id: 'msg_1', from_handle: 'unknown' }
  const db = { botRequests: { getBotRequest: () => ({ record: '{"fromService":{}}' }) } }
  const noRoute = refusing(() =>
    serviceReplyAddress(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a request with no route is refused on these alone.
      { parts: { orchestration: { getOrchestrationDb: () => db } } } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
      asked as never
    )
  )
  expect(await refusal(runtime, [noRoute], 'fork.testRefusal')).toEqual({
    code: 'reply_no_route',
    message: expect.stringContaining('No reply was sent.'),
    data: { effectsApplied: false }
  })

  const slow = refusing(() => withGitHubSourceDeadline(new Promise(() => {}), 1))
  expect(await refusal(runtime, [slow], 'fork.testRefusal')).toEqual({
    code: 'github_source_timeout',
    message: expect.stringContaining('No answer from GitHub')
  })
})

// Errors whose code is not looked up in the list.
const NOT_LISTED = new Set([
  // The mapping passes these on by their class, whatever the code.
  'AgentConversationRefusal',
  'BotItemError',
  'InvalidArgumentError',
  // These never leave the host.
  'AgentSessionPreDispatchError',
  'ChatSurviveRefusedError'
])

const lostCodes = (file: string, source: string): string[] =>
  thrownErrorCodes(file, source)
    .filter(({ error }) => !NOT_LISTED.has(error))
    .filter(({ code }) => {
      const error = Object.assign(new Error('Refused.'), { code })
      return mapRuntimeError('1', { runtimeId: 'r' }, error).error.code !== code
    })
    .map(({ code, line }) => `${file}:${line} ${code}: add it to FORK_RPC_ERROR_CODES`)

it('has every code the fork throws in the list', () => {
  const root = resolve(import.meta.dirname, '../../../..')
  const files = globSync('src/{main,shared}/**/fork/**/*.ts', { cwd: root })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => !/\.test|\/testing\//.test(file))
  const sources = files.map((file) => ({ file, source: readFileSync(join(root, file), 'utf8') }))
  expect(sources.flatMap(({ file, source }) => lostCodes(join(root, file), source))).toEqual([])
  const thrown = new Set(
    sources.flatMap(({ file, source }) =>
      thrownErrorCodes(join(root, file), source).map(({ code }) => code)
    )
  )
  expect(FORK_RPC_ERROR_CODES.filter((code) => !thrown.has(code))).toEqual([])
})

it('finds a new code however it is given to the error', () => {
  const source = `
const GONE_CODE = 'made_up_gone'
const CODES = { late: 'made_up_late' } as const
class MadeUpError extends Error { readonly code = 'made_up_class' }
throw new OrchestrationError('made_up_literal', 'Refused.')
throw new OrchestrationError(GONE_CODE, 'Refused.')
throw new OrchestrationError(CODES.late, 'Refused.')
throw new OrchestrationError(UNREADABLE_CODE, 'Refused.')
throw Object.assign(new Error('Refused.'), { code: 'made_up_assigned' })
throw new QuietError('A sentence for people.')
`
  expect(lostCodes('made-up.ts', source).map((line) => line.split(' ')[1])).toEqual([
    'made_up_class:',
    'made_up_literal:',
    'made_up_gone:',
    'made_up_late:',
    'UNREADABLE_CODE:',
    'made_up_assigned:'
  ])
})
