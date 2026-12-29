// BAD-1589: every workspace has a review base Orca keeps, never one the worker under review can move,
// and a review with no base is an error. Through the reviewer gate's real workspace lookup
// (resolveGateWorkspace), the real base read and gate over real git checkouts, and the move's real
// runner, import params and base handover.
import Database from '../../sqlite/sync-database'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { copyFile, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { readReviewerGateSettings } from '../../../shared/fork/reviewer-gate'
import { reviewScopeText } from '../../../shared/fork/reviewer-gate-base'
import { runWorktreeMove } from '../../../shared/fork/worktree-move/worktree-move-runner'
import { WORKTREE_MOVE_DEFAULTS } from '../../../shared/fork/worktree-move/worktree-move-settings'
import { ForkWorktreeMoveImportParams } from '../../../shared/fork/worktree-move/worktree-move-wire'
import { localCheckRunner, type CheckRunner } from '../completion-contract/check-runner'
import { resolveGateWorkspace } from '../completion-contract/gate-workspace'
import {
  exportedCreationBase,
  issueWorktreeMoveTicket,
  withCarriedBase,
  worktreeMoveBaseDeps,
  WORKTREE_MOVE_CARRIED_BASE_WINDOW_MS
} from '../worktree-move/worktree-move-base'
import { WorktreeMoveService } from '../worktree-move/worktree-move-service'
import { gitExecFileAsync, gitExecFileAsyncBuffer } from '../../git/command-runner/git-exec-file'
import { FORK_WORKTREE_MOVE_METHODS } from '../../runtime/rpc/methods/fork/fork-worktree-move'
import { runReviewGate } from './reviewer-gate'
import { NO_REVIEW_BASE_PROBLEM, readReviewBase } from './reviewer-run'
import { listReviewRuns, saveReviewGate } from './reviewer-store'

// Only Date is fixed, so the wall clock cannot change a result; timers stay real.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.UTC(2026, 0, 15, 12))
})
afterEach(() => {
  vi.useRealTimers()
})

const folders: string[] = []
const handles: Database.Database[] = []
afterEach(() => {
  for (const handle of handles.splice(0)) {
    handle.close()
  }
  for (const dir of folders.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function gitIn(cwd: string) {
  return (...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim()
}

/** A project whose origin/main (the default remote's HEAD) is one commit, and a worker worktree on it. */
function project(options: { remoteHead: boolean }) {
  const root = mkdtempSync(join(tmpdir(), 'review-base-'))
  folders.push(root)
  const repoPath = join(root, 'repo')
  execFileSync('git', ['init', '-q', '-b', 'main', repoPath])
  const git = gitIn(repoPath)
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.test')
  git('config', 'commit.gpgsign', 'false')
  writeFileSync(join(repoPath, 'calc.py'), 'def add(a, b):\n    return a + b\n')
  git('add', '.')
  git('commit', '-q', '-m', 'start')
  const base = git('rev-parse', 'HEAD')
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  if (options.remoteHead) {
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  }
  const path = join(root, 'work')
  git('worktree', 'add', '-q', '-b', 'team/task', path, 'origin/main')
  const work = gitIn(path)
  writeFileSync(join(path, 'calc.py'), 'def add(a, b):\n    return b + a\n')
  work('commit', '-q', '-am', 'work')
  return { repoPath, path, base, work, head: work('rev-parse', 'HEAD') }
}

/** Orca's workspace records, kept as the store keeps them, for a workspace on this host. */
function memoryStore(repoPath: string) {
  const repo = { id: 'repo_1', path: repoPath, kind: 'git' as const }
  const metas = new Map<string, Partial<WorktreeMeta>>()
  return {
    metas,
    getRepo: (id: string) => (id === repo.id ? repo : undefined),
    getRepos: () => [repo],
    getProjects: () => [],
    getWorktreeMetaForHost: (id: string, hostId: string) =>
      hostId === 'local' ? metas.get(id) : undefined,
    setWorktreeMeta: (target: { id: string }, meta: Partial<WorktreeMeta>) => {
      const next = { ...metas.get(target.id), ...meta }
      metas.set(target.id, next)
      return next
    }
  }
}

function lookup(store: ReturnType<typeof memoryStore>, path: string) {
  return resolveGateWorkspace(
    {
      resolveRuntimeFileTarget: async () => ({
        worktree: { repoId: 'repo_1', path, git: { branch: 'refs/heads/team/task' } },
        executionHostId: 'local'
      }),
      store: () => store as never
    },
    `repo_1::${path}`
  )
}

async function reviewBaseOf(store: ReturnType<typeof memoryStore>, path: string, head: string) {
  const resolved = await lookup(store, path)
  return readReviewBase({ ...resolved!, runner: localCheckRunner }, head)
}

describe.skipIf(process.platform === 'win32')(
  'the review base of every workspace (BAD-1589)',
  () => {
    it('is read once in the project, kept, and not moved by refs the worker changes later', async () => {
      const { repoPath, path, base, work, head } = project({ remoteHead: true })
      const store = memoryStore(repoPath)
      // A workspace from before the record: the first review reads its base in the project and keeps it.
      expect(await reviewBaseOf(store, path, head)).toEqual({
        base: { ref: 'origin/main', sha: base },
        recorded: false,
        problem: null
      })
      expect(store.metas.get(`repo_1::${path}`)?.forkCreationBase).toEqual({
        ref: 'origin/main',
        sha: base
      })
      // The worker drops origin/HEAD and moves origin/main onto its own head.
      work('symbolic-ref', '--delete', 'refs/remotes/origin/HEAD')
      work('update-ref', 'refs/remotes/origin/main', head)
      expect(await reviewBaseOf(store, path, head)).toEqual({
        base: { ref: 'origin/main', sha: base },
        recorded: true,
        problem: null
      })
    })

    it('is an error the coordinator is told about when no record and no project ref resolves', async () => {
      const { repoPath, path, head } = project({ remoteHead: false })
      const store = memoryStore(repoPath)
      expect(await reviewBaseOf(store, path, head)).toEqual({
        base: null,
        recorded: false,
        problem: NO_REVIEW_BASE_PROBLEM
      })
      expect(store.metas.get(`repo_1::${path}`)?.forkCreationBase).toBeUndefined()
      const resolved = await lookup(store, path)
      const db = new Database(':memory:')
      handles.push(db)
      const reviewers: string[] = []
      const runner: CheckRunner = async (target, command, timeoutMs) => {
        if (!/^(?:GIT_GRAFT_FILE=\S+ )?git /u.test(command)) {
          reviewers.push(command)
        }
        return localCheckRunner(target, command, timeoutMs)
      }
      const escalations: string[] = []
      saveReviewGate({ db }, 'task_1', { focus: 'correctness', agent: 'codex', maxRounds: null })
      const deps = {
        db: { db },
        settings: () => readReviewerGateSettings({}),
        workspace: async () => ({ ...resolved!, runner }),
        workerAgent: () => 'claude',
        deliver: async () => true,
        escalate: async ({ text }: { text: string }) => {
          escalations.push(text)
        },
        sleep: async () => undefined
      }
      const request = {
        taskId: 'task_1',
        dispatchId: 'ctx_1',
        worktreeId: 'wt_1',
        outcome: 'succeeded' as const
      }
      await runReviewGate(deps, request)
      await expect.poll(() => escalations.length, { timeout: 15_000 }).toBe(1)
      expect(listReviewRuns({ db }, 'task_1').map((run) => run.status)).toEqual(['error', 'error'])
      expect(escalations[0]).toContain('no recorded review base')
      expect(reviewers).toEqual([])
      expect(reviewScopeText(null)).not.toMatch(/origin\/main|merge base|try /u)
    })

    it('moves with the workspace: the target keeps the base the source had', async () => {
      const source = project({ remoteHead: true })
      const sourceStore = memoryStore(source.repoPath)
      const recorded = { ref: 'origin/main', sha: source.base }
      sourceStore.setWorktreeMeta({ id: 'src' }, { forkCreationBase: recorded })
      const target = project({ remoteHead: true })
      const targetStore = memoryStore(target.repoPath)
      const targetId = `repo_1::${target.path}`
      const importService = targetService(targetStore, targetId, target.path)
      const imports: Record<string, unknown>[] = []
      const result = await runWorktreeMove({
        call: async (side, method, params) => {
          switch (`${side} ${method}`) {
            case 'source fork.worktreeMove.inspect':
              return {
                worktreeId: 'src',
                displayName: 'work',
                path: source.path,
                branch: 'team/task',
                head: source.head,
                repoId: 'repo_1',
                projectId: 'proj_1',
                remote: 'origin',
                upstream: 'origin/team/task',
                dirty: false,
                home: '/home/someone',
                comment: '',
                wsl: false,
                chats: []
              }
            case 'target projectHostSetup.list':
              return {
                setups: [
                  {
                    projectId: 'proj_1',
                    hostId: 'runtime:env',
                    repoId: 'repo_1',
                    setupState: 'ready'
                  }
                ]
              }
            case 'source fork.worktreeMove.export':
              return {
                head: source.head,
                patch: null,
                patchBytes: 0,
                creationBase: await exportedCreationBase(
                  worktreeMoveBaseDeps(runtimeOf(sourceStore)),
                  'src'
                ),
                transcripts: [],
                skipped: [],
                stopped: []
              }
            case 'target fork.worktreeMove.begin':
              return callMethod('fork.worktreeMove.begin', params)
            case 'target worktree.create':
              // The target's create (an existing branch) reads a base of its own there.
              targetStore.setWorktreeMeta(
                { id: targetId },
                {
                  orcaCreatedAt: Date.now(),
                  forkCreationBase: { ref: 'origin/main', sha: target.base }
                }
              )
              return { worktree: { id: targetId, git: { path: target.path, branch: 'team/task' } } }
            case 'target fork.worktreeMove.import':
              imports.push(params)
              return importService.import(ForkWorktreeMoveImportParams.parse(params))
            default:
              return {}
          }
        },
        worktree: 'id:src',
        sourceHostId: 'local',
        targetHostId: 'runtime:env',
        targetLabel: 'another host',
        settings: { ...WORKTREE_MOVE_DEFAULTS, markSource: false },
        stopTurns: false,
        randomUuid: () => '00000000-0000-4000-8000-000000000001'
      })
      expect(result.kind).toBe('moved')
      expect(result.kind === 'moved' ? result.warnings : []).toEqual([])
      expect(targetStore.metas.get(targetId)?.forkCreationBase).toEqual(recorded)
      expect((await lookup(targetStore, target.path))?.creationBase).toEqual(recorded)

      // BAD-1620: the ticket is used up; the same import sent again keeps nothing.
      targetStore.setWorktreeMeta({ id: targetId }, { forkCreationBase: { ...recorded } })
      const replay = await importService.import(
        ForkWorktreeMoveImportParams.parse({
          ...imports[0],
          creationBase: { ref: 'origin/main', sha: target.head }
        })
      )
      expect(replay.creationBase).toBe('not-kept')
      expect(targetStore.metas.get(targetId)?.forkCreationBase).toEqual(recorded)
    })

    // BAD-1620: a worker in a workspace Orca created a minute ago calls the import by hand with
    // its own head as the base, so its review would compare almost nothing.
    it('is not changed by an import a worker makes by hand on its new workspace', async () => {
      const { repoPath, path, base, head } = project({ remoteHead: true })
      const store = memoryStore(repoPath)
      const id = `repo_1::${path}`
      const own = { ref: 'origin/main', sha: base }
      store.setWorktreeMeta({ id }, { orcaCreatedAt: Date.now() - 60_000, forkCreationBase: own })
      const service = targetService(store, id, path)
      const handMade = {
        worktree: `id:${id}`,
        sourcePath: '/elsewhere/work',
        sourceHome: '/home/someone',
        creationBase: { ref: 'origin/main', sha: head }
      }

      expect(
        (await service.import(ForkWorktreeMoveImportParams.parse(handMade))).creationBase
      ).toBe('not-kept')
      // A ticket the worker asks for itself is newer than its workspace, so it is no move's.
      const { moveTicket } = (await callMethod('fork.worktreeMove.begin', {
        repo: 'id:repo_1',
        branch: 'team/task'
      })) as {
        moveTicket: string
      }
      expect(
        (await service.import(ForkWorktreeMoveImportParams.parse({ ...handMade, moveTicket })))
          .creationBase
      ).toBe('not-kept')
      // A ticket this host never issued is the same as none.
      expect(
        (
          await service.import(
            ForkWorktreeMoveImportParams.parse({ ...handMade, moveTicket: 'c'.repeat(64) })
          )
        ).creationBase
      ).toBe('not-kept')
      expect(store.metas.get(id)?.forkCreationBase).toEqual(own)
      expect((await reviewBaseOf(store, path, head)).base).toEqual(own)
    })

    it('is not handed to a workspace Orca did not just create', async () => {
      const store = memoryStore('/nowhere')
      const own = { ref: 'origin/main', sha: 'a'.repeat(40) }
      store.setWorktreeMeta({ id: 'old' }, { orcaCreatedAt: 0, forkCreationBase: own })
      const { moveTicket } = issueWorktreeMoveTicket(
        { repo: 'id:repo_1', branch: 'team/task' },
        () => 0
      )
      const deps = worktreeMoveBaseDeps(
        runtimeOf(store),
        () => WORKTREE_MOVE_CARRIED_BASE_WINDOW_MS + 1
      )
      const carried = { ref: 'origin/main', sha: 'b'.repeat(40) }
      const old = { id: 'old', repoId: 'repo_1', branch: 'refs/heads/team/task' }
      expect(await withCarriedBase({}, old, { creationBase: carried, moveTicket }, deps)).toEqual({
        creationBase: 'not-kept'
      })
      expect(store.metas.get('old')?.forkCreationBase).toEqual(own)
    })
  }
)

function runtimeOf(store: ReturnType<typeof memoryStore>) {
  return {
    parts: {
      commands: { resolveRuntimeFileTarget: async () => ({ executionHostId: 'local' as const }) },
      host: { requireStore: () => store as never }
    }
  }
}

/** The target host's real move service for one workspace, with its real base handover. */
function targetService(store: ReturnType<typeof memoryStore>, id: string, path: string) {
  const home = mkdtempSync(join(tmpdir(), 'review-base-home-'))
  folders.push(home)
  return new WorktreeMoveService({
    fs: {
      size: async (file) => (await stat(file).catch(() => null))?.size ?? null,
      read: (file) => readFile(file),
      write: (file, data) => writeFile(file, data),
      exists: async (file) => (await stat(file).catch(() => null)) !== null,
      rename: (from, to) => rename(from, to),
      copy: (from, to) => copyFile(from, to),
      tempDir: () => mkdtemp(join(home, 'tmp-')),
      remove: (file) => rm(file, { recursive: true, force: true })
    },
    home: () => home,
    claudeHome: () => join(home, '.claude'),
    codexHome: () => join(home, '.codex'),
    now: () => new Date(),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the import reads only these fields.
    showWorktree: async () =>
      ({ id, repoId: 'repo_1', git: { path, branch: 'refs/heads/team/task' } }) as never,
    git: async (args, options) => (await gitExecFileAsync(args, options)).stdout,
    gitBuffer: async (args, options) => (await gitExecFileAsyncBuffer(args, options)).stdout,
    records: () => [],
    summary: () => undefined,
    stopTurn: async () => true,
    findTranscript: async () => null,
    isWslPath: () => false,
    sleep: async () => undefined,
    moveBase: worktreeMoveBaseDeps(runtimeOf(store))
  })
}

/** A fork.worktreeMove method as the runtime registers it. */
async function callMethod(name: string, params: unknown): Promise<unknown> {
  const method = FORK_WORKTREE_MOVE_METHODS.find((entry) => entry.name === name)!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: begin reads no context.
  return method.handler(method.params.parse(params) as never, {} as never)
}
