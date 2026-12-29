// BAD-2188: a delete of a workspace with nested worktrees that is refused changes nothing. Real git
// and a real archive hook, through the window's own handler and the RPC the CLI and a phone call.
// BAD-2223: nor does one refused over a terminal that would not stop.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import { registerWorktreeRemovalHandlers } from '../../ipc/worktrees/removal/register-worktree-removal-handlers'
import type { WorktreeIpcContext } from '../../ipc/worktrees/worktree-ipc-context'
import { mergeWorktreeMetaForWrite } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../providers/pty/registry'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { WORKTREE_METHODS } from '../../runtime/rpc/methods/workspaces/worktree'
import { loadWorktreeRemovalRecords } from '../../workspaces/removal/worktree-background-removal'

installRealWorkerThreadChildProcesses()

let scratch: string
let repo: Repo
let parent: GitWorktreeInfo
let nested: GitWorktreeInfo
let runtime: OrcaRuntimeService
/** Running terminals by session id, true for one that ignores the stop, and every stop asked for. */
const terminals = new Map<string, boolean>()
const stops: string[] = []
const realProvider = getLocalPtyProvider()

function openTerminal(worktree: GitWorktreeInfo, ignoresStop = false): string {
  const id = `owner::${worktree.path}@@terminal`
  terminals.set(id, ignoresStop)
  return id
}

function git(cwd: string, ...args: string[]): string {
  const identity = ['-c', 'user.name=Orca', '-c', 'user.email=test@example.invalid']
  return execFileSync('git', [...identity, ...args], { cwd, encoding: 'utf8', stdio: 'pipe' })
}

const hookRuns = (): string[] =>
  existsSync(join(scratch, 'hook-runs'))
    ? readFileSync(join(scratch, 'hook-runs'), 'utf8').trim().split('\n')
    : []

/** Every checkout's hook writes its folder's name; `parentStep` runs in the workspace's own only. */
async function setUp(parentStep: string): Promise<void> {
  const path = join(scratch, 'repo')
  await mkdir(path)
  git(path, 'init', '-q', '-b', 'main')
  const script = [
    `basename "$PWD" >> "${scratch}/hook-runs"`,
    `if [ "$(basename "$PWD")" = parent ]; then ${parentStep}; fi`
  ]
  writeFileSync(
    join(path, 'orca.yaml'),
    `scripts:\n  archive: |\n${script.map((line) => `    ${line}\n`).join('')}`
  )
  git(path, 'add', '.')
  git(path, 'commit', '-qm', 'seed')
  git(path, 'worktree', 'add', '-qb', 'parent', join(scratch, 'parent'))
  git(path, 'worktree', 'add', '-qb', 'nested', join(scratch, 'parent', 'nested'))
  const [, first, second] = await listWorktreesStrict(path)
  parent = first!
  nested = second!
  repo = {
    id: 'owner',
    path,
    displayName: 'repo',
    badgeColor: '',
    addedAt: 1,
    hookSettings: {
      mode: 'auto',
      commandSourcePolicy: 'shared-only',
      scripts: { setup: '', archive: '' }
    }
  }
  const store = Object.assign(
    partialRuntimeStore({
      getProjects: () => [],
      getRepos: () => [repo],
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getAllWorktreeMeta: () => ({}),
      getWorktreeMeta: () => undefined,
      removeWorktreeMeta: () => {},
      setWorktreeMeta: (_target, meta) => mergeWorktreeMetaForWrite(undefined, meta)
    }),
    { getProjectHostSetups: () => [], getProfileStorageDirectory: () => scratch }
  )
  runtime = new OrcaRuntimeService(store)
  vi.spyOn(runtime.parts.queries, 'listTerminals').mockResolvedValue({
    terminals: [],
    totalCount: 0,
    truncated: false
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: teardown only lists the provider's processes and stops them.
  const provider = {
    listProcesses: async () =>
      [...terminals.keys()].map((id) => ({ id, cwd: '/', title: 'terminal' })),
    shutdown: async (id: string) => {
      stops.push(id)
      if (terminals.get(id)) {
        throw new Error('the process did not exit')
      }
      terminals.delete(id)
    }
  } as unknown as IPtyProvider
  setLocalPtyProvider(provider)
  vi.spyOn(runtime.parts.host, 'getLocalProvider').mockReturnValue(provider)
}

const approved = () => [nested, parent].map(({ path, head, branch }) => ({ path, head, branch }))

/** Null when the delete went through, else what it was refused with. */
type Remove = (allowUnverifiedPtyStop?: boolean) => Promise<string | null>

const fromWindow: Remove = async (allowUnverifiedPtyStop) => {
  const handlers = new Map<string, (event: unknown, args: unknown) => unknown>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies the members the removal handlers read.
  const context = {
    mainWindow: { isDestroyed: () => true },
    store: runtime.parts.host.requireStore(),
    runtime,
    worktreeRemovalsInFlight: new Map()
  } as unknown as WorktreeIpcContext
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration only calls `handle`.
  const ipc = {
    handle: (name: string, handler: (event: unknown, args: unknown) => unknown) =>
      void handlers.set(name, handler)
  } as unknown as Parameters<typeof registerWorktreeRemovalHandlers>[1]
  registerWorktreeRemovalHandlers(context, ipc)
  try {
    await handlers.get('worktrees:remove')!(null, {
      worktreeId: `owner::${parent.path}`,
      force: true,
      allowUnverifiedPtyStop,
      approvedNestedWorktrees: approved()
    })
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

const overRpc: Remove = async (allowUnverifiedPtyStop) => {
  const reply = await new RpcDispatcher({ runtime, methods: WORKTREE_METHODS }).dispatch({
    id: 'rm',
    authToken: 'test',
    method: 'worktree.rm',
    params: {
      worktree: `id:owner::${parent.path}`,
      force: true,
      allowUnverifiedPtyStop,
      runHooks: true,
      waitForBackgroundRemoval: true,
      approvedNestedWorktrees: approved()
    }
  })
  return reply.ok ? null : reply.error.message
}

beforeEach(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-parent-first-')))
  await mkdir(join(scratch, 'records'))
  await loadWorktreeRemovalRecords(join(scratch, 'records'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  setLocalPtyProvider(realProvider)
  terminals.clear()
  stops.length = 0
  await removeTree(scratch)
})

// Each case runs dozens of real git processes, slow when other test files run beside it.
describe.skipIf(process.platform === 'win32').each([
  ['the window', fromWindow],
  ['worktree.rm', overRpc]
])('a delete with nested worktrees from %s', { timeout: 30_000 }, (_door, remove) => {
  const nestedIsWhole = async () => {
    expect(existsSync(join(nested.path, 'orca.yaml'))).toBe(true)
    expect((await listWorktreesStrict(repo.path)).map(({ path }) => path)).toContain(nested.path)
  }

  it('is refused over an unpushed clone before a nested worktree or the hook is touched', async () => {
    await setUp('true')
    git(parent.path, 'clone', '-q', repo.path, 'tools/clone')
    const clone = join(parent.path, 'tools', 'clone')
    git(clone, 'commit', '-q', '--allow-empty', '-m', 'only here')
    expect(await remove()).toMatch(/tools\/clone \(commits or a stash on no remote\)/)
    await nestedIsWhole()
    expect(hookRuns()).toEqual([])
  })

  it('names a clone inside a nested worktree the same way', async () => {
    await setUp('true')
    git(nested.path, 'clone', '-q', repo.path, 'clone')
    writeFileSync(join(nested.path, 'clone', 'edit.txt'), 'made-up work\n')
    expect(await remove()).toMatch(/nested\/clone \(uncommitted changes\)/)
    await nestedIsWhole()
    expect(hookRuns()).toEqual([])
  })

  it('is refused by a failing archive hook with the nested worktree still there', async () => {
    await setUp('exit 7')
    expect(await remove()).toMatch(/archive/i)
    await nestedIsWhole()
    expect(hookRuns()).toEqual(['parent'])
  })

  it('still clears the records of a workspace whose folder was deleted by hand', async () => {
    await setUp('true')
    await removeTree(parent.path)
    expect(await remove()).toBeNull()
    expect(await listWorktreesStrict(repo.path)).toHaveLength(1)
    expect(hookRuns()).toEqual([])
  })

  it('deletes both when nothing is to protect, each hook once, also when a hook commits', async () => {
    await setUp(
      'git -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m hook'
    )
    writeFileSync(join(nested.path, 'draft.txt'), 'approved to go\n')
    expect(await remove()).toBeNull()
    expect(existsSync(parent.path)).toBe(false)
    expect(await listWorktreesStrict(repo.path)).toHaveLength(1)
    expect(hookRuns().sort()).toEqual(['nested', 'parent'])
  })

  it('is refused over a terminal that ignores the stop, with the nested worktree still there', async () => {
    await setUp('true')
    const stuck = openTerminal(parent, true)
    const inNested = openTerminal(nested)
    expect(await remove()).toContain(stuck)
    await nestedIsWhole()
    expect(hookRuns()).toEqual(['parent'])
    expect(stops).toEqual([stuck])
    expect([...terminals.keys()]).toEqual([stuck, inNested])
  })

  it('is refused over such a terminal in a nested worktree, and names that worktree', async () => {
    await setUp('true')
    openTerminal(nested, true)
    expect(await remove()).toContain(`Could not delete nested worktree ${nested.path}`)
    await nestedIsWhole()
  })

  it('stops each terminal once when it goes through', async () => {
    await setUp('true')
    const ids = [openTerminal(parent), openTerminal(nested)]
    expect(await remove()).toBeNull()
    expect(await listWorktreesStrict(repo.path)).toHaveLength(1)
    expect(stops.toSorted()).toEqual(ids.toSorted())
  })

  it('goes through over a terminal that ignores the stop for Delete anyway', async () => {
    await setUp('true')
    openTerminal(parent, true)
    expect(await remove(true)).toBeNull()
    expect(await listWorktreesStrict(repo.path)).toHaveLength(1)
  })
})
