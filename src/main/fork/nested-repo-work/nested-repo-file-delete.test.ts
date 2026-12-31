// BAD-2307: real repositories and the real files.delete call. It removes a clone with its commits
// for good, so only the refusal keeps them.
import { existsSync } from 'node:fs'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { readNestedRepoDeleteRefusal } from '#shared/fork/nested-repo-delete'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import type { RpcDispatchStreamingOptions } from '../../runtime/rpc/dispatch/dispatcher-stream-options'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import {
  createRealWorkspaceRpc,
  fixtureGit,
  type RealWorkspaceRpc
} from '../real-workspace-rpc.test-fixture'

installRealWorkerThreadChildProcesses()

const PHONE: RpcDispatchStreamingOptions = { pairedDeviceId: 'made-up', clientKind: 'mobile' }
const PAIRED_WINDOW: RpcDispatchStreamingOptions = {
  pairedDeviceId: 'made-up',
  clientKind: 'runtime',
  clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
}
// A paired client that does not say it is a person's window: read as an agent.
const AGENT: RpcDispatchStreamingOptions = { pairedDeviceId: 'made-up', clientKind: 'runtime' }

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
const DELETED = { result: { ok: true } }

async function clone(path: string, unpushed?: string): Promise<void> {
  await fixtureGit(workspace.scratch, 'clone', '-q', `file://${remote}`, at(path))
  if (unpushed) {
    await fixtureGit(at(path), 'commit', '-q', '--allow-empty', '-m', unpushed)
  }
}

function deleteFolder(
  relativePath: string,
  options: RpcDispatchStreamingOptions,
  extra: { recursive?: boolean; forkDeleteNestedRepos?: boolean } = {}
) {
  const params = { relativePath, recursive: true, expectedExecutionHostId: 'local', ...extra }
  return workspace.call('files.delete', params, options)
}

it.each([
  ['phone', PHONE],
  ['paired window', PAIRED_WINDOW]
])('names an unpushed commit and deletes only on a second yes: %s', async (_name, person) => {
  await clone('tools/deep/clone', 'Made-up page')
  for (const path of ['tools/deep/clone', 'tools', 'tools/deep/clone/.git']) {
    const refused = await deleteFolder(path, person)
    expect(refused).toEqual({
      error: expect.stringMatching(/tools\/deep\/clone \(.*no remote: [0-9a-f]+ Made-up page\)/)
    })
    expect(readNestedRepoDeleteRefusal('error' in refused ? refused.error : '')).toMatch(
      /Made-up page\)\.$/
    )
  }
  expect(await deleteFolder('tools', AGENT, { forkDeleteNestedRepos: true })).toHaveProperty(
    'error'
  )
  expect(existsSync(at('tools/deep/clone/.git/HEAD'))).toBe(true)
  expect(await deleteFolder('tools', person, { forkDeleteNestedRepos: true })).toEqual(DELETED)
  expect(existsSync(at('tools'))).toBe(false)
})

it('deletes a pushed clone at once and keeps one that cannot be read', async () => {
  await clone('done')
  await mkdir(at('broken/.git/objects'), { recursive: true })
  expect(await deleteFolder('done', PHONE)).toEqual(DELETED)
  expect(existsSync(at('done'))).toBe(false)
  expect(await deleteFolder('broken', PHONE)).toEqual({
    error: expect.stringContaining('broken (unreadable)')
  })
  expect(existsSync(at('broken'))).toBe(true)
})

it('does not ask about a file, a plain folder, or what a deleted link points at', async () => {
  await clone('clone', 'Made-up page')
  await mkdir(at('plain'))
  await writeFile(at('loose.txt'), 'made-up\n')
  await symlink(at('clone'), at('link'), 'junction')
  expect(await deleteFolder('loose.txt', PHONE, { recursive: false })).toEqual(DELETED)
  expect(await deleteFolder('plain', PHONE)).toEqual(DELETED)
  expect(await deleteFolder('link', PHONE)).toEqual(DELETED)
  expect(existsSync(at('link'))).toBe(false)
  expect(existsSync(at('clone/.git/HEAD'))).toBe(true)
})
