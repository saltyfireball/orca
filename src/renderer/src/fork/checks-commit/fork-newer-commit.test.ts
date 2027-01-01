// BAD-2353: Fix checks starts no agent on the logs of a commit that is no longer the newest. The real
// fix action of the pull request page; the store's two GitHub reads and the agent launch are stand-ins.
import { beforeEach, expect, it, vi } from 'vitest'
import type { PRCheckDetail } from '#shared/github/checks/check-types'

const io = vi.hoisted(() => ({
  fetchPRChecks: vi.fn(),
  fetchPRCheckDetails: vi.fn(),
  start: vi.fn(async (_args: { basePrompt: string }) => true),
  message: vi.fn()
}))
vi.mock('@/store/actions', () => ({ appStoreActions: io }))
vi.mock('@/lib/source-control/checks/fix-checks-agent-launch', () => ({
  startFixChecksAgent: io.start
}))
vi.mock('sonner', () => ({
  toast: { message: io.message, success: vi.fn(), error: vi.fn() }
}))

const { fixBrokenPullRequestChecks } =
  await import('@/components/pull-request-page/checks/fix-launch')

const OLD = 'a'.repeat(40)
const NEW = 'b'.repeat(40)
const failing = (observedHeadSha: string, checkRunId: number): PRCheckDetail => ({
  name: 'unit tests',
  status: 'completed',
  conclusion: 'failure',
  url: null,
  checkRunId,
  observedHeadSha
})

async function fix(now: () => Promise<PRCheckDetail[]>) {
  io.fetchPRChecks.mockImplementation(now)
  const refreshMovedChecks = vi.fn(async () => null)
  const list = [failing(OLD, 1)]
  await fixBrokenPullRequestChecks({
    targetRepoId: 'r1',
    fixingChecks: false,
    failedChecks: list,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fix reads only these fields of the item.
    item: { number: 7, title: 'Add', url: 'https://github.com/acme/widgets/pull/7' } as never,
    repoPath: '/repo',
    prRepo: null,
    list,
    refreshMovedChecks,
    mountedRef: { current: true },
    setFixingChecks: () => {},
    setFixChecksComposerPrompt: () => {}
  })
  return refreshMovedChecks
}

beforeEach(() => {
  vi.clearAllMocks()
  io.fetchPRCheckDetails.mockResolvedValue(null)
})

it.each([
  ['its checks are there', [failing(NEW, 2)]],
  ['none of its checks are there yet', []]
])('starts no agent after a push, when %s', async (_when, now) => {
  const refresh = await fix(async () => now)
  expect(io.start).not.toHaveBeenCalled()
  expect(io.fetchPRCheckDetails).not.toHaveBeenCalled()
  expect(refresh).toHaveBeenCalledOnce()
  expect(io.message).toHaveBeenCalledWith(expect.stringContaining('newer commit'))
})

it('starts as before with no push, and when GitHub cannot be asked', async () => {
  for (const now of [async () => [failing(OLD, 1)], () => Promise.reject(new Error('offline'))]) {
    const refresh = await fix(now)
    expect(refresh).not.toHaveBeenCalled()
  }
  expect(io.start).toHaveBeenCalledTimes(2)
  expect(io.start.mock.calls[0]![0].basePrompt).toContain('unit tests')
})
