// BAD-2353: the phone starts no fix on the logs of a commit that is no longer the newest, and a rerun
// names the commit whose checks it shows. The real prompt and rerun calls over a stand-in connection.
import { expect, it } from 'vitest'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import { FORK_NEWER_COMMIT_ERROR } from '#shared/fork/checks-commit'
import { buildPrFixChecksPrompt } from '../../source-control/review/agent-launch/pr-ai-triage-prompt'
import { fetchRerunPRChecks } from '../../source-control/review/github-operations/github-pr-mutations'

const OLD = 'a'.repeat(40)
const NEW = 'b'.repeat(40)
const failing = (observedHeadSha: string): PRCheckDetail => ({
  name: 'unit tests',
  status: 'completed',
  conclusion: 'failure',
  url: null,
  checkRunId: 1,
  observedHeadSha
})

function host(now: PRCheckDetail[]) {
  const calls: { method: string; params: unknown }[] = []
  const client = {
    sendRequest: async (method: string, params: unknown) => {
      calls.push({ method, params })
      const result =
        method === 'github.prChecks'
          ? now
          : method === 'github.rerunPRChecks'
            ? { ok: true, count: 1 }
            : null
      return { id: '1', ok: true, result, _meta: { runtimeId: 'r' } }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the calls under test only send requests.
  return { calls, client: client as never }
}

const fix = (client: never, onNewerCommit?: () => void) =>
  buildPrFixChecksPrompt({
    client,
    worktreeId: 'r1::/work/app',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the prompt reads only these fields.
    pr: { number: 7, title: 'Add', url: 'https://github.com/acme/widgets/pull/7' } as never,
    checks: [failing(OLD)],
    onNewerCommit
  })

it('reads no log and refreshes once someone pushed', async () => {
  for (const now of [[failing(NEW)], []]) {
    const { calls, client } = host(now)
    let refreshed = 0
    await expect(fix(client, () => (refreshed += 1))).rejects.toThrow(FORK_NEWER_COMMIT_ERROR)
    expect(calls.map(({ method }) => method)).toEqual(['github.prChecks'])
    expect(refreshed).toBe(1)
  }
})

it('builds the prompt as before when nobody pushed', async () => {
  const { calls, client } = host([failing(OLD)])
  expect(await fix(client)).toContain('unit tests')
  expect(calls.map(({ method }) => method)).toEqual(['github.prChecks', 'github.prCheckDetails'])
})

it('sends the shown commit with a rerun', async () => {
  const { calls, client } = host([])
  await fetchRerunPRChecks(client, 'r1::/work/app', { prNumber: 7, shownHeadSha: OLD })
  expect(calls[0]).toMatchObject({ method: 'github.rerunPRChecks', params: { shownHeadSha: OLD } })
})
