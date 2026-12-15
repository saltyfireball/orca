// Fork (BAD-1828): `orca agent wait --until settled` through the real CLI handler and spec.
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_SEND_WAIT_HANDLERS } from '../agents/agent-send-wait'
import { AGENT_CONVERSATION_COMMAND_SPECS } from '../specs/agent-conversations'
import { FORK_AGENT_WAIT_SETTLED_RUNTIME_CAPABILITY } from '../../shared/fork/agent-wait-settled'
import { withForkAgentWaitUntilFlag } from './agent-wait-settled-flag'

const REQUEST = '0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e'

afterEach(() => {
  vi.restoreAllMocks()
  process.exitCode = undefined
})

function host(capabilities: string[], wait: Record<string, unknown>) {
  const call = vi.fn(async (method: string) => ({
    id: 'rpc-1',
    ok: true,
    result: method === 'status.get' ? { capabilities } : { requestId: REQUEST, ...wait }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only call and environmentSelector
  return { call, client: { call, environmentSelector: null } as never }
}

async function runWait(client: never, until?: string): Promise<string> {
  const lines: string[] = []
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    lines.push(String(line))
  })
  await AGENT_SEND_WAIT_HANDLERS['agent wait']!({
    flags: new Map<string, string | boolean>([
      ['request-id', REQUEST],
      ...(until === undefined ? [] : [['until', until] as [string, string]])
    ]),
    client,
    cwd: '/',
    json: false
  })
  return lines.join('\n')
}

it('--until settled asks the host for the settled wait and prints what still runs on timeout', async () => {
  const { call, client } = host([FORK_AGENT_WAIT_SETTLED_RUNTIME_CAPABILITY], {
    status: 'timed_out',
    stage: 'settling',
    holds: [{ kind: 'worker_running', taskId: 'task_1', title: 'alpha', dispatchId: 'ctx_1' }]
  })

  const out = await runWait(client, 'settled')

  expect(call).toHaveBeenCalledWith(
    'agent.wait',
    { requestId: REQUEST, timeoutMs: 60_000, until: 'settled' },
    expect.anything()
  )
  expect(out).toContain('alpha')
  expect(process.exitCode).toBe(2)
})

it('needs_answer exits 3 and names the question', async () => {
  const { client } = host([FORK_AGENT_WAIT_SETTLED_RUNTIME_CAPABILITY], {
    status: 'needs_answer',
    question: { id: 'question-7', kind: 'question' }
  })

  expect(await runWait(client, 'settled')).toContain('question-7')
  expect(process.exitCode).toBe(3)
})

it('a host without the settled wait is refused before any wait', async () => {
  const { call, client } = host([], { status: 'done', outcome: 'success' })

  await expect(runWait(client, 'settled')).rejects.toThrow('cannot wait --until settled')
  expect(call).toHaveBeenCalledTimes(1)
  await expect(runWait(client, 'later')).rejects.toThrow('--until takes settled.')
})

it('plain wait sends no until and keeps its exit codes', async () => {
  const { call, client } = host([], { status: 'done', outcome: 'success' })

  await runWait(client)

  expect(call).toHaveBeenCalledTimes(1)
  expect(call).toHaveBeenCalledWith(
    'agent.wait',
    { requestId: REQUEST, timeoutMs: 60_000 },
    expect.anything()
  )
  expect(process.exitCode).toBe(0)
})

it('agent wait lists --until in its usage and flags', () => {
  const spec = withForkAgentWaitUntilFlag(AGENT_CONVERSATION_COMMAND_SPECS).find(
    (candidate) => candidate.path.join(' ') === 'agent wait'
  )
  expect(spec?.usage).toContain('[--until settled]')
  expect(spec?.allowedFlags).toContain('until')
})
