// BAD-1398: the Codex worker threads a server starts must find their entry in the server install.
// The server build emitted these three entries but ORCAD_ARTIFACTS did not list them, so a server
// install never copied them and each feature failed there with the worker's entry missing.
import { basename } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { orcadArtifactFilenames } from '../../shared/remote-runtime/orcad-distribution/orcad-artifacts'

const requested = vi.hoisted(() => [] as string[])

vi.mock('../worker-threads/worker-thread-spawn', () => ({
  spawnWorkerThread: (entryPath: string) => {
    requested.push(entryPath)
    throw new Error(`no worker in this test: ${entryPath}`)
  }
}))

const { getCodexHistoryDiskUsage } =
  await import('../codex/history/disk-usage/codex-history-disk-usage')
const { createCodexRolloutHistoryReferencesClient } =
  await import('../codex/history/cleanup/codex-rollout-history-references-client')
const { startCodexAccountCopiesWorker } =
  await import('../codex/history/shared-store/codex-account-copies-worker')

// Every server target ships the same JavaScript entries.
const SERVER_TARGETS = ['linux-x64', 'linux-arm64-musl', 'darwin-arm64', 'win32-x64']

async function entryRequestedBy(start: () => Promise<unknown>): Promise<string> {
  requested.length = 0
  await start().catch(() => undefined)
  expect(requested).toHaveLength(1)
  return basename(requested[0])
}

describe('Codex worker entries a server starts ship with it (BAD-1398)', () => {
  afterEach(() => {
    requested.length = 0
  })

  it.each([
    // Settings > Agents: the history size line asks the owning host (workspaceCleanup.codexHistoryDiskUsage).
    [
      'Codex history disk usage',
      () => getCodexHistoryDiskUsage({ codexSessionSourceHome: undefined })
    ],
    // The workspace cleanup runner's chat history sweep deletes Codex rollouts of deleted workspaces.
    [
      'Codex rollout history references',
      async () => {
        const references = createCodexRolloutHistoryReferencesClient(new AbortController().signal)
        await references.prepare([]).finally(() => references.close())
      }
    ],
    // Shared Codex history across accounts cleans up old account copies (macOS and Windows hosts).
    ['Codex account copies', async () => startCodexAccountCopiesWorker()]
  ])('%s', async (_feature, start) => {
    const entry = await entryRequestedBy(start)
    for (const target of SERVER_TARGETS) {
      expect(orcadArtifactFilenames(target, []), target).toContain(entry)
    }
  })
})
