// BAD-2257: an agent's words to an issue tracker or review host, through the real dispatcher and the
// real methods, read where the runtime hands them to the service's client.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import type { RpcCallerIdentity } from '../../runtime/rpc/callers/rpc-caller-identity'
import { loadAllRpcMethods } from '../../runtime/rpc/methods/rpc-method-registry'
import { FORK_MASKED_HOLDERS, FORK_MASKED_WORDS, FORK_MASKED_WRITES } from './agent-text-mask'

const METHODS = await loadAllRpcMethods()

// Made up, and put together at runtime so no secret scanner takes it for a real one.
const KEY = ['ghp', 'FAKE1'.repeat(8).slice(0, 36)].join('_')
const SAID = `The log says ${KEY}.`
const MASKED = 'The log says [GitHub token removed].'

afterEach(() => vi.restoreAllMocks())

const CALLS = [
  ['linear.issueAddComment', 'linearIssueAddComment', { input: 'SMP-1', body: SAID }],
  ['linear.issueCreate', 'linearIssueCreate', { title: SAID, body: SAID }],
  ['linear.saveIssue', 'linearSaveIssue', { input: 'SMP-1', description: SAID }],
  ['jira.addIssueComment', 'jiraAddIssueComment', { key: 'SMP-1', body: SAID }],
  ['github.addIssueComment', 'addRepoIssueComment', { repo: 'r', number: 1, body: SAID }],
  ['github.updatePR', 'updateRepoPRDetails', { repo: 'r', prNumber: 1, updates: { body: SAID } }],
  ['gitlab.addMRComment', 'addGitLabRepoMRComment', { repo: 'r', iid: 1, body: SAID }],
  [
    'gitlab.addMRInlineComment',
    'addGitLabRepoMRInlineComment',
    {
      repo: 'r',
      iid: 1,
      input: { body: SAID, path: 'a.ts', line: 1, baseSha: 'a', startSha: 'b', headSha: 'c' }
    }
  ],
  [
    'hostedReview.create',
    'createHostedReview',
    { repo: 'r', provider: 'github', base: 'main', title: SAID, body: SAID }
  ]
] as const

async function sent(
  [method, writer, params]: readonly [string, string, object],
  caller: RpcCallerIdentity
): Promise<string> {
  const runtime = new OrcaRuntimeService()
  const write = vi.fn(async () => ({ ok: true }))
  Object.defineProperty(runtime, writer, { value: write })
  const dispatcher = new RpcDispatcher({ runtime, methods: METHODS })
  const reply = await dispatcher.dispatch(
    { id: '1', authToken: 't', method, params },
    { caller, ...(caller.kind === 'paired-device' ? { pairedDeviceId: caller.deviceId } : {}) }
  )
  expect(reply).toMatchObject({ ok: true })
  expect(write).toHaveBeenCalledTimes(1)
  return JSON.stringify(write.mock.calls[0])
}

describe("an agent's comments, issues and review texts", () => {
  it.each(CALLS)('%s goes out without the key', async (...call) => {
    const words = await sent(call, { kind: 'local-cli' })
    expect(words).toContain(MASKED)
    expect(words).not.toContain(KEY)
  })

  it.each(CALLS)("%s keeps a person's words from the app", async (...call) => {
    expect(await sent(call, { kind: 'desktop' })).toContain(SAID)
  })

  it('leaves shas, ids and links as they are', async () => {
    const body =
      '3a57ac5fcbf6a8858881f9ff0852bb8c20bc6289 1b4e28ba-2fa1-4d3b-9a3f-1c5d2e7f8a90 ' +
      'https://example.test/a/b?code=Zm9vYmFyMTIzNDU2Nzg5MGFiY2RlZg&page=2#frag'
    const call = ['jira.addIssueComment', 'jiraAddIssueComment', { key: 'SMP-1', body }] as const
    expect(await sent(call, { kind: 'local-cli' })).toContain(body)
  })
})

it('lists every tracker and review call that takes words', () => {
  // A reaction's `content` is one of eight names.
  const wordless = /\.(?:list|get|search|find|lookup)|[gG]enerate|\.setPRCommentReaction$/
  const takesWords = METHODS.filter(({ name, params }) => {
    if (!/^(?:linear|jira|github|gitlab|bitbucket|hostedReview)\./.test(name) || !params) {
      return false
    }
    const shape = shapeOf(params)
    const held = FORK_MASKED_HOLDERS.flatMap((holder) => Object.keys(shapeOf(shape[holder])))
    return [...Object.keys(shape), ...held].some(
      (field) => field !== 'url' && FORK_MASKED_WORDS.some((word) => word === field)
    )
  }).map(({ name }) => name)
  expect(
    takesWords.filter((name) => !FORK_MASKED_WRITES.has(name) && !wordless.test(name))
  ).toEqual([])
  const known = new Set<string>(METHODS.map(({ name }) => name))
  expect([...FORK_MASKED_WRITES].filter((name) => !known.has(name))).toEqual([])
})

/** A Zod object's fields, through optional and refined wrappers; none for any other type. */
function shapeOf(schema: unknown): Record<string, unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Zod's own public fields, each checked before use.
  const type = schema as { shape?: Record<string, unknown>; unwrap?: () => unknown } | undefined
  return type?.shape ?? (type?.unwrap ? shapeOf(type.unwrap()) : {})
}
