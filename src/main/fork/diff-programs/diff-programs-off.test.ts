// BAD-2306: opening a diff starts no textconv or filter program that the checkout's own config names,
// unless the project is trusted. Real git, through the RPC the phone and a paired window use and
// through the window's own IPC. Each program notes its run in `marker`.
import { existsSync } from 'node:fs'
import { chmod, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersistedTrustedOrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { FilesystemHandlerContext } from '../../ipc/filesystem/filesystem-handler-context'
import type { IpcHandleListener } from '../../ipc/lazy-ipc-handle-group'
import { registerFilesystemGitDiffHandlers } from '../../ipc/filesystem/source-control/filesystem-git-diff-handlers'
import { registerFilesystemGitStatusHandlers } from '../../ipc/filesystem/source-control/filesystem-git-status-handlers'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import {
  createRealWorkspaceRpc,
  fixtureGit,
  type RealWorkspaceRpc
} from '../real-workspace-rpc.test-fixture'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
installRealWorkerThreadChildProcesses()

let workspace: RealWorkspaceRpc
let trust: PersistedTrustedOrcaHooks
let marker: string
const extras = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the trust check reads this field only.
  getUI: () => ({ trustedOrcaHooks: trust }) as never,
  updateUI: () => {},
  getProjectHostSetups: () => []
}

const config = (scope: '--local' | '--global', key: string, value: string) =>
  fixtureGit(workspace.checkout, 'config', scope, key, value)
const ran = async () => (existsSync(marker) ? await readFile(marker, 'utf8') : '')

async function program(name: string, body: string): Promise<string> {
  const file = join(workspace.scratch, `${name}.sh`)
  await writeFile(file, `#!/bin/sh\necho ${name} >> "${marker}"\n${body}\n`)
  await chmod(file, 0o755)
  return file
}
const textconv = (name: string) => program(name, 'tr a-z A-Z < "$1"')
const smudge = (name: string) => program(name, 'sed s/^/smudged-/')

beforeEach(async () => {
  trust = {}
  workspace = await createRealWorkspaceRpc(extras)
  marker = join(workspace.scratch, 'marker')
  await writeFile(
    join(workspace.scratch, 'gitconfig'),
    '[user]\n\tname = T\n\temail = t@example.test\n'
  )
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(workspace.scratch, 'gitconfig'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  await writeFile(join(workspace.checkout, '.gitattributes'), '*.txt diff=x filter=x\n')
  await writeFile(join(workspace.checkout, 'a.txt'), 'one\n')
  await fixtureGit(workspace.checkout, 'add', '-A')
  await fixtureGit(workspace.checkout, 'commit', '-qm', 'one')
  await writeFile(join(workspace.checkout, 'a.txt'), 'two\n')
  await fixtureGit(workspace.checkout, 'commit', '-qam', 'two')
  await writeFile(join(workspace.checkout, 'a.txt'), 'three\n')
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await workspace.dispose()
})

/** The old and new text of every kind of diff of a.txt the app opens. */
async function openDiffs() {
  const [head, base] = (await fixtureGit(workspace.checkout, 'rev-parse', 'HEAD', 'HEAD^')).split(
    '\n'
  )
  const filePath = 'a.txt'
  const texts = async (method: string, params: object) => {
    const answer = await workspace.call(method, { filePath, ...params })
    expect(answer).toHaveProperty('result.originalContent')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checked just above.
    const { result } = answer as {
      result: { originalContent: string; modifiedContent: string }
    }
    return [result.originalContent, result.modifiedContent]
  }
  return {
    worktree: await texts('git.diff', { staged: false }),
    commit: await texts('git.commitDiff', { commitOid: head, parentOid: base }),
    branch: await texts('git.branchDiff', {
      compare: { baseRef: 'main', baseOid: base, headOid: head, mergeBase: base }
    })
  }
}
const RAW = {
  worktree: ['two\n', 'three\n'],
  commit: ['one\n', 'two\n'],
  branch: ['one\n', 'two\n']
}

describe.skipIf(process.platform === 'win32')(
  'a diff of a checkout whose config names programs',
  () => {
    it('runs none of them and shows the stored text', async () => {
      await config('--local', 'diff.x.textconv', await textconv('textconv'))
      await config('--local', 'filter.x.smudge', await smudge('smudge'))
      await config('--local', 'filter.x.clean', await program('clean', 'cat'))
      expect(await openDiffs()).toEqual(RAW)
      // `git add -N` of a moved file makes the diff look for its old name, which reads edited files.
      await writeFile(join(workspace.checkout, 'moved.txt'), 'two\n')
      await fixtureGit(workspace.checkout, '-c', 'filter.x.clean=', 'add', '-N', 'moved.txt')
      await workspace.call('git.diff', { filePath: 'moved.txt', staged: false })
      expect(await ran()).toBe('')
    })

    it("still runs the person's own global programs, also where the checkout names others", async () => {
      await config('--global', 'diff.x.textconv', await textconv('global-textconv'))
      await config('--global', 'filter.x.smudge', await smudge('global-smudge'))
      const converted = ['SMUDGED-ONE\n', 'SMUDGED-TWO\n']
      const expected = {
        worktree: ['smudged-two\n', 'three\n'],
        commit: converted,
        branch: converted
      }
      expect(await openDiffs()).toEqual(expected)
      await config('--local', 'diff.x.textconv', await textconv('textconv'))
      await config('--local', 'diff.x.cachetextconv', 'true')
      await config('--local', 'filter.x.smudge', await smudge('smudge'))
      await config('--local', 'core.hooksPath', workspace.scratch)
      const hook = await program('reference-transaction', 'cat > /dev/null')
      await writeFile(join(workspace.scratch, 'reference-transaction'), await readFile(hook))
      await chmod(join(workspace.scratch, 'reference-transaction'), 0o755)
      expect(await openDiffs()).toEqual(expected)
      expect(new Set((await ran()).trim().split('\n'))).toEqual(
        new Set(['global-smudge', 'global-textconv'])
      )
    })

    it('runs them in a trusted project, from the next look on', async () => {
      await config('--local', 'diff.x.textconv', await textconv('textconv'))
      expect(await openDiffs()).toEqual(RAW)
      trust = { owner: { all: { approvedAt: 1 } } }
      const converted = ['ONE\n', 'TWO\n']
      expect(await openDiffs()).toEqual({ ...RAW, commit: converted, branch: converted })
      expect(await ran()).toContain('textconv')
    })

    it("does the same in the window's own diffs", async () => {
      await config('--local', 'diff.x.textconv', await textconv('textconv'))
      await config('--local', 'filter.x.smudge', await smudge('smudge'))
      const handlers = new Map<string, IpcHandleListener>()
      const repo = {
        id: 'owner',
        path: workspace.checkout,
        displayName: 'r',
        badgeColor: '',
        addedAt: 1
      }
      const context = {
        store: {
          getRepos: () => [repo],
          getSettings: () => ({}),
          getProjects: () => [],
          ...extras
        },
        gitStatusCancellations: {}
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the diffs read only these store fields.
      } as unknown as FilesystemHandlerContext
      const ipc = {
        handle: (channel: string, listener: IpcHandleListener) =>
          void handlers.set(channel, listener)
      }
      registerFilesystemGitStatusHandlers(context, ipc)
      registerFilesystemGitDiffHandlers(context, ipc)
      const head = (await fixtureGit(workspace.checkout, 'rev-parse', 'HEAD')).trim()
      const open = (channel: string, args: object) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers ignore the event.
        handlers.get(channel)?.({} as IpcMainInvokeEvent, {
          worktreePath: workspace.checkout,
          filePath: 'a.txt',
          ...args
        })
      const openBoth = async () => [
        await open('git:diff', { staged: false }),
        await open('git:commitDiff', { commitOid: head })
      ]
      expect(await openBoth()).toMatchObject([
        { originalContent: 'two\n' },
        { modifiedContent: 'two\n' }
      ])
      expect(await ran()).toBe('')
      trust = { owner: { all: { approvedAt: 1 } } }
      expect(await openBoth()).toMatchObject([
        { originalContent: 'smudged-two\n' },
        { modifiedContent: 'SMUDGED-TWO\n' }
      ])
    })
  }
)
