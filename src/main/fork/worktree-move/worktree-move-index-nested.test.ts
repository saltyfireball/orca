// BAD-1550: a workspace move keeps what was staged, refuses a submodule or nested repository with
// work it would leave behind, and says what it carried. Two clones of one bare remote stand in for
// the two hosts; each side runs the real move service over real git, and the real runner moves.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { gitExecFileAsync, gitExecFileAsyncBuffer } from '../../git/command-runner/git-exec-file'
import type { RuntimeWorktreeRecord } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import {
  runWorktreeMove,
  type WorktreeMoveRunResult
} from '../../../shared/fork/worktree-move/worktree-move-runner'
import { WORKTREE_MOVE_DEFAULTS } from '../../../shared/fork/worktree-move/worktree-move-settings'
import {
  WorktreeMoveService,
  type WorktreeMoveDeps,
  type WorktreeMoveFs
} from './worktree-move-service'

const posix = process.platform !== 'win32'
let root: string
let remote: string
let source: string
let targetClone: string
let target: string

function git(cwd: string, args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'protocol.file.allow=always', '-c', 'core.excludesFile=/dev/null', ...args],
    {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
    }
  )
}

function identity(cwd: string): void {
  git(cwd, ['config', 'user.email', 'test@example.com'])
  git(cwd, ['config', 'user.name', 'Test'])
}

const fs: WorktreeMoveFs = {
  size: async (path) => (await stat(path).catch(() => null))?.size ?? null,
  read: (path) => readFile(path),
  write: async (path, data) => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, data)
  },
  exists: async (path) => (await stat(path).catch(() => null)) !== null,
  rename: (from, to) => rename(from, to),
  copy: (from, to) => copyFile(from, to),
  tempDir: () => mkdtemp(join(tmpdir(), 'orca-move-test-')),
  remove: (path) => rm(path, { recursive: true, force: true })
}

function record(id: string, path: string): RuntimeWorktreeRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service reads only these fields.
  return {
    id,
    displayName: 'feature',
    repoId: 'repo-app',
    projectId: null,
    comment: '',
    git: { path, branch: 'refs/heads/feature' }
  } as unknown as RuntimeWorktreeRecord
}

function service(
  id: string,
  path: () => string,
  overrides: Partial<WorktreeMoveDeps> = {}
): WorktreeMoveService {
  return new WorktreeMoveService({
    fs,
    home: () => root,
    claudeHome: () => join(root, 'claude'),
    codexHome: () => join(root, 'codex'),
    now: () => new Date(0),
    showWorktree: async () => record(id, path()),
    git: async (args, options) => (await gitExecFileAsync(args, options)).stdout,
    gitBuffer: async (args, options) => (await gitExecFileAsyncBuffer(args, options)).stdout,
    records: () => [],
    summary: () => undefined,
    stopTurn: async () => true,
    findTranscript: async () => null,
    isWslPath: () => false,
    sleep: async () => undefined,
    ...overrides
  })
}

async function move(): Promise<WorktreeMoveRunResult> {
  const sourceService = service('repo-app::source', () => source)
  const targetService = service('repo-app::target', () => target)
  return runWorktreeMove({
    worktree: 'id:repo-app::source',
    sourceHostId: 'local',
    targetHostId: 'runtime:target-host',
    targetLabel: 'target-host',
    settings: { ...WORKTREE_MOVE_DEFAULTS, chats: false },
    stopTurns: false,
    randomUuid: () => '00000000-0000-4000-8000-000000000000',
    call: async (side, method, params) => {
      const selector = String(params.worktree ?? '')
      if (side === 'source' && method === 'fork.worktreeMove.inspect') {
        return sourceService.inspect(selector)
      }
      if (side === 'source' && method === 'fork.worktreeMove.export') {
        return sourceService.export({ ...params, worktree: selector })
      }
      if (side === 'source' && method === 'git.push') {
        git(source, ['push', '-q', '-u', 'origin', 'feature'])
        return {}
      }
      if (side === 'source' && method === 'worktree.set') {
        return {}
      }
      if (side === 'target' && method === 'projectHostSetup.list') {
        return { setups: [{ repoId: 'repo-app', hostId: 'local', setupState: 'ready' }] }
      }
      if (side === 'target' && method === 'worktree.create') {
        // BAD-1720: the target checks out with the repository's programs off unless it trusts the project.
        expect(params).toMatchObject({ forkRepoProgramsOff: true })
        git(targetClone, ['fetch', '-q', 'origin'])
        git(targetClone, ['worktree', 'add', '-q', '-b', 'feature', target, 'origin/feature'])
        return { worktree: { id: 'repo-app::target', git: { path: target, branch: 'feature' } } }
      }
      if (side === 'target' && method === 'fork.worktreeMove.import') {
        return targetService.import({
          ...(params as Parameters<WorktreeMoveService['import']>[0]),
          worktree: selector
        })
      }
      throw new Error(`unexpected ${side} ${method}`)
    }
  })
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-move-index-'))
  remote = join(root, 'remote.git')
  source = join(root, 'source')
  targetClone = join(root, 'target-clone')
  target = join(root, 'target-feature')
  git(root, ['init', '-q', '--bare', '-b', 'main', remote])
  git(root, ['clone', '-q', remote, source])
  identity(source)
  await writeFile(join(source, 'a.txt'), 'a1\n')
  await writeFile(join(source, 'b.txt'), 'b1\n')
  git(source, ['add', '.'])
  git(source, ['commit', '-q', '-m', 'init'])
  git(source, ['push', '-q', 'origin', 'HEAD:main'])
  git(source, ['switch', '-q', '-c', 'feature'])
  await writeFile(join(source, 'b.txt'), 'b2\n')
  git(source, ['commit', '-q', '-am', 'feature work'])
  git(root, ['clone', '-q', remote, targetClone])
  identity(targetClone)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe.skipIf(!posix)('moving a workspace', () => {
  it('keeps staged staged and unstaged unstaged, and lists what it carried', async () => {
    await writeFile(join(source, 'a.txt'), 'a2 staged\n')
    git(source, ['add', 'a.txt'])
    await writeFile(join(source, 'a.txt'), 'a3 unstaged on top\n')
    await writeFile(join(source, 'b.txt'), 'b3 unstaged\n')
    await writeFile(join(source, 'c.txt'), 'c new and staged\n')
    git(source, ['add', 'c.txt'])
    await writeFile(join(source, 'd.txt'), 'd untracked\n')

    const result = await move()

    expect(result.kind).toBe('moved')
    if (result.kind !== 'moved') {
      return
    }
    expect(git(target, ['diff', '--cached', '--name-only']).split('\n').filter(Boolean)).toEqual([
      'a.txt',
      'c.txt'
    ])
    expect(git(target, ['diff', '--name-only']).split('\n').filter(Boolean)).toEqual([
      'a.txt',
      'b.txt'
    ])
    expect(git(target, ['show', ':a.txt'])).toBe('a2 staged\n')
    expect(await readFile(join(target, 'a.txt'), 'utf8')).toBe('a3 unstaged on top\n')
    expect(git(target, ['ls-files', '--others', '--exclude-standard'])).toBe('d.txt\n')
    expect(result.carried).toEqual({
      commits: 1,
      staged: ['a.txt', 'c.txt'],
      unstaged: ['a.txt', 'b.txt'],
      untracked: ['d.txt'],
      counts: { staged: 2, unstaged: 2, untracked: 1 }
    })
    expect(result.warnings).toEqual([])
  })

  // BAD-2368
  it('moves with core.splitIndex on, and leaves the own index of the source readable', async () => {
    git(source, ['config', 'core.splitIndex', 'true'])
    git(source, ['config', 'splitIndex.sharedIndexExpire', 'now'])
    git(source, ['update-index', '--split-index'])
    for (let file = 0; file < 20; file += 1) {
      await writeFile(join(source, `new-${file}.txt`), 'new\n')
    }

    expect((await move()).kind).toBe('moved')
    expect(await readFile(join(target, 'new-19.txt'), 'utf8')).toBe('new\n')
    expect(git(source, ['status', '--porcelain']).split('\n').filter(Boolean)).toHaveLength(20)
  })

  it('refuses when a submodule has uncommitted edits, naming it', async () => {
    const library = join(root, 'library')
    git(root, ['init', '-q', '-b', 'main', library])
    identity(library)
    await writeFile(join(library, 'lib.txt'), 'lib1\n')
    git(library, ['add', '.'])
    git(library, ['commit', '-q', '-m', 'lib'])
    git(source, ['submodule', 'add', '-q', library, 'modules/shared'])
    git(source, ['commit', '-q', '-m', 'add submodule'])
    git(source, ['push', '-q', 'origin', 'feature'])
    await writeFile(join(source, 'modules', 'shared', 'lib.txt'), 'edited inside the submodule\n')

    const result = await move()

    expect(result.kind).toBe('refuse')
    expect(result.kind === 'refuse' && result.plan.code).toBe('nested-work')
    expect(result.kind === 'refuse' && result.plan.message).toContain(
      'modules/shared (uncommitted changes)'
    )
  })

  it('refuses when a repository nested in the workspace has edits, naming it', async () => {
    const nested = join(source, 'tools', 'helper')
    await mkdir(nested, { recursive: true })
    git(nested, ['init', '-q', '-b', 'main'])
    identity(nested)
    await writeFile(join(nested, 'helper.txt'), 'draft\n')

    const result = await move()

    expect(result.kind).toBe('refuse')
    expect(result.kind === 'refuse' && result.plan.message).toContain(
      'tools/helper (uncommitted changes)'
    )
  })

  it('moves a plain workspace as before', async () => {
    const result = await move()

    expect(result.kind).toBe('moved')
    if (result.kind !== 'moved') {
      return
    }
    expect(result.patch).toEqual({ kind: 'none' })
    expect(git(target, ['rev-parse', 'HEAD'])).toBe(git(source, ['rev-parse', 'HEAD']))
    expect(git(target, ['status', '--porcelain'])).toBe('')
    expect(result.carried?.commits).toBe(1)
  })
})

// BAD-1593: an operation in progress would arrive as plain edits, so the move refuses before it carries.
describe.skipIf(!posix)('moving a workspace mid-operation', () => {
  async function conflictOnMain(): Promise<void> {
    git(source, ['switch', '-q', 'main'])
    await writeFile(join(source, 'b.txt'), 'b on main\n')
    git(source, ['commit', '-q', '-am', 'main work'])
    git(source, ['switch', '-q', 'feature'])
  }

  function failing(args: string[]): void {
    try {
      git(source, args)
    } catch {
      return
    }
    throw new Error(`expected git ${args.join(' ')} to stop on a conflict`)
  }

  it('refuses a merge with unmerged files before anything is carried, naming the merge', async () => {
    await conflictOnMain()
    failing(['merge', '-q', 'main'])
    const remoteFeature = git(root, ['ls-remote', remote, 'refs/heads/feature']).trim()

    const result = await move()

    expect(result.kind).toBe('refuse')
    expect(result.kind === 'refuse' && result.plan.code).toBe('in-progress')
    expect(result.kind === 'refuse' && result.plan.message).toContain('A merge is in progress')
    expect(result.kind === 'refuse' && result.plan.message).toContain('b.txt')
    expect(result.kind === 'refuse' && result.plan.message).toContain('git merge --abort')
    expect(git(root, ['ls-remote', remote, 'refs/heads/feature']).trim()).toBe(remoteFeature)
    expect(git(source, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD']).trim()).not.toBe('')
  })

  it('refuses a rebase, a cherry-pick and a revert in progress the same way', async () => {
    await conflictOnMain()
    failing(['rebase', '-q', 'main'])
    let result = await move()
    expect(result.kind === 'refuse' && result.plan.message).toContain('A rebase is in progress')
    git(source, ['rebase', '--abort'])

    failing(['cherry-pick', 'main'])
    result = await move()
    expect(result.kind === 'refuse' && result.plan.message).toContain(
      'A cherry-pick is in progress'
    )
    git(source, ['cherry-pick', '--abort'])

    await writeFile(join(source, 'b.txt'), 'b3 on feature\n')
    git(source, ['commit', '-q', '-am', 'more feature work'])
    failing(['revert', '--no-edit', 'HEAD~1'])
    result = await move()
    expect(result.kind === 'refuse' && result.plan.message).toContain('A revert is in progress')
  })
})

// BAD-1631: the source refuses in its own export, and a pick or revert of several commits stopped
// between two of them (only the sequencer folder left) is an operation in progress too.
describe.skipIf(!posix)('the source refusing a workspace mid-operation', () => {
  const exportDirectly = () =>
    service('repo-app::source', () => source).export({
      worktree: 'id:repo-app::source',
      patch: true
    })

  function stopped(args: string[]): void {
    try {
      git(source, args)
    } catch {
      return
    }
    throw new Error(`expected git ${args.join(' ')} to stop on a conflict`)
  }

  /** Resolves the stopped step and commits it by hand, so only the rest of the sequence is left. */
  async function commitStoppedStep(): Promise<void> {
    await writeFile(join(source, 'b.txt'), 'resolved\n')
    git(source, ['add', 'b.txt'])
    git(source, ['-c', 'core.editor=true', 'commit', '-q', '--no-edit'])
  }

  it('refuses an export called without the planner on a merge in progress', async () => {
    git(source, ['switch', '-q', 'main'])
    await writeFile(join(source, 'b.txt'), 'b on main\n')
    git(source, ['commit', '-q', '-am', 'main work'])
    git(source, ['switch', '-q', 'feature'])
    stopped(['merge', '-q', 'main'])

    await expect(exportDirectly()).rejects.toThrow(/A merge is in progress.*git merge --abort/su)
  })

  it('refuses a multi-commit cherry-pick stopped between commits, in the planner and the export', async () => {
    git(source, ['switch', '-q', '-c', 'side', 'main'])
    await writeFile(join(source, 'b.txt'), 'b on side\n')
    git(source, ['commit', '-q', '-am', 'side one'])
    for (const name of ['s2.txt', 's3.txt']) {
      await writeFile(join(source, name), `${name}\n`)
      git(source, ['add', name])
      git(source, ['commit', '-q', '-m', name])
    }
    git(source, ['switch', '-q', 'feature'])
    stopped(['cherry-pick', 'main..side'])
    await commitStoppedStep()
    expect(git(source, ['ls-files', '--unmerged'])).toBe('')
    const remoteFeature = git(root, ['ls-remote', remote, 'refs/heads/feature']).trim()

    const result = await move()

    expect(result.kind).toBe('refuse')
    expect(result.kind === 'refuse' && result.plan.code).toBe('in-progress')
    expect(result.kind === 'refuse' && result.plan.message).toContain(
      'A cherry-pick is in progress'
    )
    expect(result.kind === 'refuse' && result.plan.message).toContain('git cherry-pick --abort')
    await expect(exportDirectly()).rejects.toThrow('A cherry-pick is in progress')
    expect(git(root, ['ls-remote', remote, 'refs/heads/feature']).trim()).toBe(remoteFeature)
  })

  it('names a multi-commit revert stopped between commits as a revert', async () => {
    for (const [content, message] of [
      ['b3\n', 'r1'],
      ['b4\n', 'r2']
    ]) {
      await writeFile(join(source, 'b.txt'), content)
      git(source, ['commit', '-q', '-am', message])
    }
    stopped(['revert', '--no-edit', 'HEAD~1', 'HEAD~2'])
    await commitStoppedStep()

    const result = await move()

    expect(result.kind === 'refuse' && result.plan.message).toContain('A revert is in progress')
    await expect(exportDirectly()).rejects.toThrow('A revert is in progress')
  })

  it('exports a clean checkout as before', async () => {
    const exported = await exportDirectly()
    expect(exported.patch).toBeNull()
    expect(exported.head).toBe(git(source, ['rev-parse', 'HEAD']).trim())
  })
})

// BAD-1628: the move's git (inspect, the carried patch and the staged diff) runs no clean or
// process filter and no external diff or textconv program the source checkout's config names.
describe.skipIf(!posix)('moving a workspace whose config names programs', () => {
  it('runs none of them and carries the files as written', async () => {
    const marker = join(root, 'program.ran')
    const script = join(root, 'program.sh')
    await writeFile(script, `#!/bin/sh\ntouch '${marker}'\ncat\n`)
    git(source, ['config', 'filter.m.clean', `sh '${script}'`])
    git(source, ['config', 'filter.p.process', `sh '${script}'`])
    git(source, ['config', 'diff.external', `sh '${script}'`])
    git(source, ['config', 'diff.t.textconv', `sh '${script}'`])
    await writeFile(join(source, '.gitattributes'), '*.txt filter=m diff=t\n*.dat filter=p\n')
    git(source, ['-c', `filter.m.clean=cat`, '-c', 'diff.t.textconv=cat', 'add', '.gitattributes'])
    git(source, ['-c', `filter.m.clean=cat`, 'commit', '-q', '-m', 'attributes'])
    await writeFile(join(source, 'a.txt'), 'a2 staged\n')
    git(source, ['-c', `filter.m.clean=cat`, 'add', 'a.txt'])
    await writeFile(join(source, 'b.txt'), 'b3 unstaged\n')
    await writeFile(join(source, 'c.dat'), 'c untracked\n')

    const result = await move()

    expect(result.kind).toBe('moved')
    expect(existsSync(marker)).toBe(false)
    expect(await readFile(join(target, 'b.txt'), 'utf8')).toBe('b3 unstaged\n')
    expect(await readFile(join(target, 'c.dat'), 'utf8')).toBe('c untracked\n')
    expect(git(target, ['-c', 'filter.m.clean=cat', 'show', ':a.txt'])).toBe('a2 staged\n')
  })
})

// BAD-1684: the import's git apply writes the carried files through no smudge program the target
// repository's config names for a path the checked-out .gitattributes marks.
describe.skipIf(!posix)('moving into a repository whose config names a smudge program', () => {
  it('runs none and writes the carried file as it was', async () => {
    const marker = join(root, 'smudge.ran')
    const script = join(root, 'smudge.sh')
    // Marks only for the file the import writes, not for what the create checks out.
    await writeFile(script, `#!/bin/sh\ncase "$1" in *.dat) touch '${marker}';; esac\ncat\n`)
    await writeFile(join(source, '.gitattributes'), '*.dat filter=m\n')
    git(source, ['add', '.gitattributes'])
    git(source, ['commit', '-q', '-m', 'attributes'])
    git(targetClone, ['config', 'filter.m.smudge', `sh '${script}' %f`])
    await writeFile(join(source, 'c.dat'), 'c untracked\n')
    // The setup is real: a plain git apply of a new .dat file here runs the program.
    git(targetClone, ['switch', '-q', '-c', 'probe'])
    await writeFile(join(targetClone, '.gitattributes'), '*.dat filter=m\n')
    const probePatch = join(root, 'probe.patch')
    await writeFile(
      probePatch,
      'diff --git a/p.dat b/p.dat\nnew file mode 100644\n--- /dev/null\n+++ b/p.dat\n@@ -0,0 +1 @@\n+p\n'
    )
    git(targetClone, ['apply', probePatch])
    expect(existsSync(marker)).toBe(true)
    await rm(marker)
    await rm(join(targetClone, 'p.dat'))
    await rm(join(targetClone, '.gitattributes'))
    git(targetClone, ['switch', '-q', 'main'])

    const result = await move()

    expect(result.kind).toBe('moved')
    expect(existsSync(marker)).toBe(false)
    expect(await readFile(join(target, 'c.dat'), 'utf8')).toBe('c untracked\n')
  })
})

// BAD-1688: the source's export refuses nested work itself (the planner's text), and stops the named
// chats' turns before it reads the checkout, so an operation a turn starts meanwhile is refused.
describe.skipIf(!posix)('the source export and nested work', () => {
  const exportDirectly = (patch?: boolean) =>
    service('repo-app::source', () => source).export({ worktree: 'id:repo-app::source', patch })

  async function nestedWithCommit(path: string): Promise<void> {
    await mkdir(path, { recursive: true })
    git(path, ['init', '-q', '-b', 'main'])
    identity(path)
    await writeFile(join(path, 'helper.txt'), 'work\n')
    git(path, ['add', '.'])
    git(path, ['commit', '-q', '-m', 'unpushed work'])
  }

  it('refuses a direct export of a nested repository holding a commit, with the planner text', async () => {
    await nestedWithCommit(join(source, 'tools', 'helper'))

    const planned = await move()
    expect(planned.kind === 'refuse' && planned.plan.code).toBe('nested-work')
    const message = planned.kind === 'refuse' ? planned.plan.message : ''
    expect(message).toContain('tools/helper (commits on no remote)')

    await expect(exportDirectly(true)).rejects.toThrow(message)
    await expect(exportDirectly()).rejects.toThrow(message)
  })

  it('refuses a direct export of a linked worktree inside the workspace with a commit', async () => {
    const inner = join(source, 'inner')
    git(source, ['worktree', 'add', '-q', '-b', 'inner', inner])
    await writeFile(join(inner, 'inner.txt'), 'inner work\n')
    git(inner, ['add', '.'])
    git(inner, ['commit', '-q', '-m', 'inner work'])

    await expect(exportDirectly(true)).rejects.toThrow(
      'A submodule or nested repository has work a move would leave behind: inner (commits on no remote)'
    )
  })

  it('counts uncommitted nested changes only when the patch travels, as the planner does', async () => {
    const nested = join(source, 'tools', 'helper')
    await mkdir(nested, { recursive: true })
    git(nested, ['init', '-q', '-b', 'main'])
    await writeFile(join(nested, 'helper.txt'), 'draft\n')

    await expect(exportDirectly(true)).rejects.toThrow('tools/helper (uncommitted changes)')
    const left = await exportDirectly(false)
    expect(left.head).toBe(git(source, ['rev-parse', 'HEAD']).trim())
  })

  it('stops the named turns before it reads the checkout, so a merge the turn began is refused', async () => {
    git(source, ['switch', '-q', 'main'])
    await writeFile(join(source, 'm.txt'), 'main side\n')
    git(source, ['add', 'm.txt'])
    git(source, ['commit', '-q', '-m', 'main side'])
    git(source, ['switch', '-q', 'feature'])
    const events: string[] = []
    let working = true
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the export reads only these fields.
    const chat = {
      sessionId: 'chat-1',
      provider: 'claude',
      providerHandleChain: [],
      conversationName: 'helper chat',
      location: { workspaceId: 'repo-app::source' }
    } as unknown as ReturnType<WorktreeMoveDeps['records']>[number]
    const sourceService = service('repo-app::source', () => source, {
      records: () => [chat],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readBusyChat reads only these fields.
      summary: (sessionId) =>
        ({
          sessionId,
          workspaceId: 'repo-app::source',
          hostExecutionOwned: true,
          latestPrompt: '',
          conversationName: 'helper chat',
          status: working ? 'working' : 'idle'
        }) as unknown as ReturnType<WorktreeMoveDeps['summary']>,
      git: async (args, options) => {
        events.push('git')
        return (await gitExecFileAsync(args, options)).stdout
      },
      // The turn had begun a merge when it was stopped: MERGE_HEAD is left in the source.
      stopTurn: async () => {
        events.push('stop')
        git(source, ['merge', '--no-commit', '--no-ff', '-q', 'main'])
        working = false
        return true
      }
    })

    await expect(
      sourceService.export({
        worktree: 'id:repo-app::source',
        stopTurns: true,
        sessionIds: ['chat-1'],
        patch: true
      })
    ).rejects.toThrow(/A merge is in progress/u)
    expect(events[0]).toBe('stop')
  })
})

// BAD-1737: the export holds every agent of the workspace, not only the chats it carries: a chat it
// leaves out is stopped (or refuses), a terminal agent working there refuses, and the check runs
// again right before the patch, so a turn that starts after the first checks is refused.
describe.skipIf(!posix)('the source export holds every agent of the workspace', () => {
  type Chat = ReturnType<WorktreeMoveDeps['records']>[number]
  const chatRecord = (sessionId: string, name: string): Chat =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the export reads only these fields.
    ({
      sessionId,
      provider: 'claude',
      providerHandleChain: [],
      conversationName: name,
      location: { workspaceId: 'repo-app::source' }
    }) as unknown as Chat

  function withChats(working: Set<string>, overrides: Partial<WorktreeMoveDeps> = {}) {
    const chats = [chatRecord('chat-carried', 'carried chat'), chatRecord('chat-left', 'left chat')]
    return service('repo-app::source', () => source, {
      records: () => chats,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readBusyChat reads only these fields.
      summary: (sessionId) =>
        ({
          sessionId,
          workspaceId: 'repo-app::source',
          hostExecutionOwned: true,
          latestPrompt: '',
          conversationName: chats.find((chat) => chat.sessionId === sessionId)?.conversationName,
          status: working.has(sessionId) ? 'working' : 'idle'
        }) as unknown as ReturnType<WorktreeMoveDeps['summary']>,
      ...overrides
    })
  }
  const exportCarried = (svc: WorktreeMoveService, stopTurns: boolean) =>
    svc.export({
      worktree: 'id:repo-app::source',
      stopTurns,
      sessionIds: ['chat-carried'],
      patch: true
    })

  it('stops a chat the move leaves out, and refuses it when turns are not stopped', async () => {
    const working = new Set(['chat-left'])
    const stoppedIds: string[] = []
    const svc = withChats(working, {
      stopTurn: async (sessionId) => {
        stoppedIds.push(sessionId)
        working.delete(sessionId)
        return true
      }
    })
    await expect(exportCarried(svc, false)).rejects.toThrow('A chat is mid-turn: left chat.')
    const exported = await exportCarried(svc, true)
    expect(stoppedIds).toEqual(['chat-left'])
    expect(exported.stopped).toEqual(['chat-left'])
  })

  it('refuses while an agent works in a terminal of the workspace', async () => {
    const svc = withChats(new Set(), {
      terminalAgents: (worktreeId) =>
        worktreeId === 'repo-app::source' ? [{ name: 'Tidy the parser' }] : []
    })
    await expect(exportCarried(svc, true)).rejects.toThrow(
      'An agent in a terminal of the workspace is mid-turn: Tidy the parser.'
    )
    const idle = withChats(new Set(), { terminalAgents: () => [] })
    expect((await exportCarried(idle, true)).patch).toBeNull()
  })

  it('refuses a turn that starts after the first checks and begins a merge before the patch', async () => {
    git(source, ['switch', '-q', 'main'])
    await writeFile(join(source, 'm.txt'), 'main side\n')
    git(source, ['add', 'm.txt'])
    git(source, ['commit', '-q', '-m', 'main side'])
    git(source, ['switch', '-q', 'feature'])
    const working = new Set<string>()
    let started = false
    const svc = withChats(working, {
      git: async (args, options) => {
        const out = (await gitExecFileAsync(args, options)).stdout
        // The in-progress read's last git has run: the left-out chat starts a turn that begins a merge.
        if (!started && args.includes('--unmerged')) {
          started = true
          working.add('chat-left')
          git(source, ['merge', '--no-commit', '--no-ff', '-q', 'main'])
        }
        return out
      }
    })
    await expect(exportCarried(svc, true)).rejects.toThrow('A chat is mid-turn: left chat.')
    expect(started).toBe(true)
  })
})
