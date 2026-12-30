// BAD-2248: real repositories and the real git.discard calls. Git clean deletes a clone with its
// commits, so only the refusal keeps them.
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { RpcDispatchStreamingOptions } from '../../runtime/rpc/dispatch/dispatcher-stream-options'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import {
  createRealWorkspaceRpc,
  fixtureGit,
  type RealWorkspaceRpc
} from '../real-workspace-rpc.test-fixture'

installRealWorkerThreadChildProcesses()

const PERSON: RpcDispatchStreamingOptions = { caller: { kind: 'desktop' } }
// A paired client that does not say it is a person's window: read as an agent.
const AGENT: RpcDispatchStreamingOptions = { pairedDeviceId: 'made-up', clientKind: 'runtime' }
const CONFIRMED = { forkDiscardNestedRepos: true }

let workspace: RealWorkspaceRpc
let remote: string

beforeEach(async () => {
  workspace = await createRealWorkspaceRpc()
  remote = join(workspace.scratch, 'remote')
  await mkdir(remote)
  await fixtureGit(remote, 'init', '-q', '-b', 'main')
  await fixtureGit(remote, 'commit', '-q', '--allow-empty', '-m', 'seed')
})

afterEach(() => workspace.dispose())

const at = (path: string) => join(workspace.checkout, path)

async function clone(path: string, unpushed?: string): Promise<void> {
  await fixtureGit(workspace.scratch, 'clone', '-q', `file://${remote}`, at(path))
  if (unpushed) {
    await fixtureGit(at(path), 'commit', '-q', '--allow-empty', '-m', unpushed)
  }
}

it('keeps a clone with an unpushed commit, names the commit, and only a person goes on', async () => {
  await clone('tools/clone', 'Made-up page')
  for (const filePath of ['tools/clone/', 'tools']) {
    for (const [params, options] of [
      [{ filePath }, PERSON],
      [{ filePath, ...CONFIRMED }, AGENT]
    ] as const) {
      expect(await workspace.call('git.discard', params, options)).toEqual({
        error: expect.stringMatching(/tools\/clone \(.*on no remote: [0-9a-f]+ Made-up page\)/)
      })
    }
  }
  expect(existsSync(at('tools/clone/.git'))).toBe(true)
  const confirmed = { filePath: 'tools/clone/', ...CONFIRMED }
  expect(await workspace.call('git.discard', confirmed, PERSON)).toEqual({ result: { ok: true } })
  expect(existsSync(at('tools/clone'))).toBe(false)
})

it('discards a pushed, unchanged clone and one outside the selection does not matter', async () => {
  await clone('done')
  await clone('other', 'Made-up page')
  const discard = { filePath: 'done/' }
  expect(await workspace.call('git.discard', discard, PERSON)).toEqual({ result: { ok: true } })
  expect(existsSync(at('done'))).toBe(false)
  expect(existsSync(at('other'))).toBe(true)
})

it('discards the rest and keeps the clones that hold work or cannot be read', async () => {
  await clone('edited')
  await writeFile(at('edited/draft.txt'), 'made-up\n')
  await clone('done')
  await mkdir(at('broken/.git/objects'), { recursive: true })
  await writeFile(at('loose.txt'), 'made-up\n')
  const filePaths = ['edited/', 'done/', 'broken/', 'loose.txt']
  expect(await workspace.call('git.bulkDiscard', { filePaths }, PERSON)).toEqual({
    result: {
      ok: true,
      refused: [
        { path: 'edited/', reason: expect.stringContaining('edited (uncommitted changes)') },
        { path: 'broken/', reason: expect.stringContaining('broken (unreadable)') }
      ]
    }
  })
  expect(filePaths.map((path) => existsSync(at(path)))).toEqual([true, false, true, false])
})
