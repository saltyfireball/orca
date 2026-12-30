// BAD-2250: a delete or rename over RPC never takes the workspace folder or its `.git`.
import { existsSync } from 'node:fs'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { normalizeRemovableRuntimePath } from '../../filesystem/runtime-relative-paths'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { createRealWorkspaceRpc, type RealWorkspaceRpc } from '../real-workspace-rpc.test-fixture'

installRealWorkerThreadChildProcesses()

const PROTECTED = ['/', '//', '.git', '.git/', '.git/HEAD', '.GIT']
const refused = { error: expect.stringContaining('invalid_relative_path') }

// What a current client sends with every file change.
const HOST = { expectedExecutionHostId: 'local' }

let workspace: RealWorkspaceRpc

beforeEach(async () => {
  workspace = await createRealWorkspaceRpc()
  await writeFile(join(workspace.checkout, 'kept.txt'), 'made-up\n')
})

afterEach(() => workspace.dispose())

const intact = () =>
  existsSync(join(workspace.checkout, '.git', 'HEAD')) &&
  existsSync(join(workspace.checkout, 'kept.txt'))

it.each(PROTECTED)('refuses to delete or rename %j', async (path) => {
  for (const recursive of [undefined, true]) {
    expect(
      await workspace.call('files.delete', { relativePath: path, recursive, ...HOST })
    ).toEqual(refused)
  }
  const from = { oldRelativePath: path, newRelativePath: 'elsewhere', ...HOST }
  expect(await workspace.call('files.rename', from)).toEqual(refused)
  const to = { oldRelativePath: 'kept.txt', newRelativePath: path, ...HOST }
  expect(await workspace.call('files.rename', to)).toEqual(refused)
  expect(intact()).toBe(true)
})

it('still deletes and renames names that only start like .git, and lists the root', async () => {
  await writeFile(join(workspace.checkout, '.gitignore'), 'x\n')
  await mkdir(join(workspace.checkout, '.github'))
  const listed = await workspace.call('files.readDir', { relativePath: '' })
  expect(JSON.stringify(listed)).toContain('kept.txt')
  const ignore = { relativePath: '.gitignore', ...HOST }
  expect(await workspace.call('files.delete', ignore)).toEqual({ result: { ok: true } })
  const github = { relativePath: '.github/', recursive: true, ...HOST }
  expect(await workspace.call('files.delete', github)).toEqual({ result: { ok: true } })
  const rename = { oldRelativePath: 'kept.txt', newRelativePath: '.gitattributes', ...HOST }
  expect(await workspace.call('files.rename', rename)).toEqual({ result: { ok: true } })
  expect((await readdir(workspace.checkout)).sort()).toEqual(['.git', '.gitattributes'])
})

it('reads the other spellings of .git that Windows and macOS open as the same folder', () => {
  for (const path of [
    '.git.',
    '.git /config',
    '.git::$INDEX_ALLOCATION',
    'GIT~1',
    '.git\\config'
  ]) {
    expect(() => normalizeRemovableRuntimePath(path, 'C:\\made-up')).toThrow()
  }
  expect(() => normalizeRemovableRuntimePath('.g\u200cit', '/made-up')).toThrow()
  expect(normalizeRemovableRuntimePath('.gitignore', 'C:\\made-up')).toBe('.gitignore')
})
