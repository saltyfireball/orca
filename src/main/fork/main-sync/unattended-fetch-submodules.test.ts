// BAD-1628, BAD-1684: the fetches Orca runs by itself (main sync, the runtime's background fetch,
// the worker cleanup's base fetch) never recurse into a submodule, whose own config the unattended
// fetch's scoped probe never reads. The submodule's config names an upload-pack program that leaves
// a marker, and the checkout asks for recursion with fetch.recurseSubmodules=true.
import { existsSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  commitFile,
  createLostWorkRepo,
  createLostWorkSandbox,
  type LostWorkSandbox
} from '../lost-work/lost-work.test-fixture'
import type { LostWorkRepo } from '../lost-work/lost-work-scan'
import { syncMainSyncRepo } from './main-sync-repo'
import { RuntimeRemoteFetchController } from '../../runtime/repositories/runtime-remote-fetch-controller'
import { fetchWorkerArchiveBases } from '../worker-archive/worker-archive-git'

let sandbox: LostWorkSandbox
let repo: LostWorkRepo
let marker: string

beforeEach(async () => {
  sandbox = await createLostWorkSandbox()
  repo = await createLostWorkRepo(sandbox)
  const library = join(sandbox.root, 'library')
  await sandbox.run(sandbox.root, 'init', '-q', '-b', 'main', library)
  await commitFile(sandbox, library, 'lib.txt', 'lib\n', 'lib')
  await sandbox.run(
    repo.path,
    '-c',
    'protocol.file.allow=always',
    'submodule',
    'add',
    '-q',
    library,
    'modules/shared'
  )
  await sandbox.run(repo.path, 'commit', '-q', '-m', 'add submodule')
  await sandbox.run(repo.path, 'push', '-q', 'origin', 'main')
  marker = join(sandbox.root, 'upload-pack.ran')
  const script = join(sandbox.root, 'upload-pack.sh')
  await writeFile(script, `#!/bin/sh\ntouch '${marker}'\nexec git-upload-pack "$@"\n`)
  // What an agent in the checkout can write: the submodule's own config, and the checkout's.
  const submodule = join(repo.path, 'modules', 'shared')
  await sandbox.run(submodule, 'config', 'remote.origin.uploadpack', `sh '${script}'`)
  await sandbox.run(submodule, 'config', 'protocol.file.allow', 'always')
  await sandbox.run(repo.path, 'config', 'fetch.recurseSubmodules', 'true')
  // The setup is real: a plain fetch here runs the submodule's program.
  await sandbox.run(repo.path, 'fetch', '-q', 'origin')
  expect(existsSync(marker)).toBe(true)
  await rm(marker)
})

afterEach(async () => {
  await sandbox.dispose()
})

// Real git clones and fetches with submodules in throwaway folders.
describe('unattended fetches and submodules', { timeout: 30_000 }, () => {
  it("main sync's fetch does not recurse into the submodule", async () => {
    const result = await syncMainSyncRepo(
      { git: (args, options) => sandbox.git(args, options), now: () => 1_000 },
      repo
    )
    expect(result.reason).not.toBe('fetch-failed')
    expect(existsSync(marker)).toBe(false)
  })

  it("the runtime's background fetch does not recurse into the submodule", async () => {
    const result = await new RuntimeRemoteFetchController().getOrStartRemoteFetch(
      repo.path,
      'origin'
    )
    expect(result).toEqual({ ok: true })
    expect(existsSync(marker)).toBe(false)
  })

  it("the worker cleanup's base fetch does not recurse into the submodule (BAD-1684)", async () => {
    await sandbox.run(repo.path, 'remote', 'set-head', 'origin', 'main')
    expect(await fetchWorkerArchiveBases(sandbox.git, repo.path)).toBe(true)
    expect(existsSync(marker)).toBe(false)
  })
})
