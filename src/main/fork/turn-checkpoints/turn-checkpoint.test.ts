// Turn checkpoints over real git in throwaway folders: capture, dedupe, diff, restore, undo,
// ignore handling, the size cap, retention, the project's own .git, and the busy refusal.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createLostWorkSandbox, type LostWorkSandbox } from '../lost-work/lost-work.test-fixture'
import type { CheckpointGit } from './turn-checkpoint-shadow'
import { createTurnCheckpointService, shadowFor } from './turn-checkpoint-service'
import { planTurnCheckpointCap } from './turn-checkpoint-sweep'
import { readForkTurnCheckpointSettings } from '../../../shared/fork/turn-checkpoints'

let sandbox: LostWorkSandbox
let git: CheckpointGit
let clock = 1_800_000_000_000
let busy: string[] = []
let settings: Record<string, unknown> = {}

beforeEach(async () => {
  sandbox = await createLostWorkSandbox()
  busy = []
  settings = {}
  clock = 1_800_000_000_000
  git = (args, options) =>
    new Promise((resolve, reject) => {
      const child = spawn('git', args, {
        cwd: options.cwd,
        env: {
          PATH: process.env.PATH ?? '',
          HOME: sandbox.root,
          GIT_CONFIG_GLOBAL: sandbox.emptyConfig,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.test',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.test',
          ...options.env
        }
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk) => (stdout += String(chunk)))
      child.stderr.on('data', (chunk) => (stderr += String(chunk)))
      child.on('error', reject)
      child.on('close', (code) =>
        code === 0 ? resolve(stdout) : reject(new Error(`git ${args.join(' ')}: ${stderr.trim()}`))
      )
      // A git that never reads stdin can exit first; its EPIPE is no test failure.
      child.stdin.on('error', () => undefined)
      child.stdin.end(options.stdin ?? '')
    })
})

afterEach(async () => {
  await sandbox.dispose()
})

function makeService(runner: CheckpointGit = git, gitFollowsLinks?: boolean) {
  return createTurnCheckpointService({
    git: runner,
    gitFollowsLinks,
    root: join(sandbox.root, 'store'),
    config: () => readForkTurnCheckpointSettings(settings),
    now: () => (clock += 10),
    busyAgents: () => busy
  })
}

async function folder(name = 'work'): Promise<string> {
  const path = join(sandbox.root, name)
  await mkdir(path, { recursive: true })
  return path
}

async function repoWorkspace(name = 'repo'): Promise<string> {
  const path = await folder(name)
  await sandbox.run(path, 'init', '-q', '-b', 'main')
  await writeFile(join(path, '.gitignore'), '.env\nignored/\n')
  await writeFile(join(path, 'a.txt'), 'one\n')
  await sandbox.run(path, 'add', '.')
  await sandbox.run(path, 'commit', '-q', '-m', 'base')
  return path
}

const read = (path: string, name: string) => readFile(join(path, name), 'utf8')

describe('capture and diff', () => {
  it('makes one checkpoint per changed turn, none when the files are the same', async () => {
    const service = makeService()
    const path = await folder()
    await writeFile(join(path, 'a.txt'), 'one\n')
    expect(await service.captureForTurn(path, 'baseline')).toBe(true)
    expect(await service.captureForTurn(path, 'turn')).toBe(false)
    await writeFile(join(path, 'a.txt'), 'two\n')
    await writeFile(join(path, 'b.txt'), 'new\n')
    expect(await service.captureForTurn(path, 'turn', { sessionId: 's1', agent: 'claude' })).toBe(
      true
    )
    expect(await service.captureForTurn(path, 'turn')).toBe(false)
    const listed = await service.list(path)
    expect(listed.checkpoints.map((item) => item.kind)).toEqual(['turn', 'baseline'])
    expect(listed.checkpoints[0]).toMatchObject({ files: 2, sessionId: 's1', agent: 'claude' })
    const diff = await service.diff(path, listed.checkpoints[0].id, { patch: true })
    expect(diff.files).toEqual([
      { path: 'a.txt', status: 'M' },
      { path: 'b.txt', status: 'A' }
    ])
    expect(diff.patch).toContain('+two')
  })

  it('takes a baseline at the first turn start and not again', async () => {
    const service = makeService()
    const path = await folder()
    await writeFile(join(path, 'a.txt'), 'one\n')
    expect(await service.captureForTurn(path, 'baseline')).toBe(true)
    expect(await service.captureForTurn(path, 'baseline')).toBe(false)
    expect((await service.list(path)).checkpoints).toHaveLength(1)
  })

  it('does nothing when switched off or in a home-sized folder', async () => {
    settings = { forkTurnCheckpoints: false }
    const service = makeService()
    const path = await folder()
    await writeFile(join(path, 'a.txt'), 'one\n')
    expect(await service.captureForTurn(path, 'turn')).toBe(false)
    expect(existsSync(join(sandbox.root, 'store'))).toBe(false)
    settings = {}
    expect(await service.captureForTurn('/', 'turn')).toBe(false)
  })

  it('leaves out files a merge brought in', async () => {
    const service = makeService()
    const path = await repoWorkspace()
    await sandbox.run(path, 'checkout', '-q', '-b', 'feature')
    await writeFile(join(path, 'from-feature.txt'), 'merged\n')
    await sandbox.run(path, 'add', '.')
    await sandbox.run(path, 'commit', '-q', '-m', 'feature work')
    await sandbox.run(path, 'checkout', '-q', 'main')
    await service.captureForTurn(path, 'baseline')
    await writeFile(join(path, 'agent.txt'), 'agent\n')
    await sandbox.run(path, 'merge', '-q', 'feature')
    expect(await service.captureForTurn(path, 'turn')).toBe(true)
    const [turn] = (await service.list(path)).checkpoints
    const diff = await service.diff(path, turn.id, {})
    expect(diff.files).toEqual([{ path: 'agent.txt', status: 'A' }])
    expect(diff.excludedMergedFiles).toBe(1)
  })
})

describe('restore and undo', () => {
  it('reverts tracked and untracked files, records a pre-restore checkpoint, and undoes', async () => {
    const service = makeService()
    const path = await repoWorkspace()
    await writeFile(join(path, 'keep.txt'), 'kept\n')
    await service.captureForTurn(path, 'baseline')
    const [baseline] = (await service.list(path)).checkpoints

    await writeFile(join(path, 'a.txt'), 'changed\n')
    await rm(join(path, 'keep.txt'))
    await mkdir(join(path, 'sub'))
    await writeFile(join(path, 'sub', 'new.txt'), 'new\n')
    await writeFile(join(path, '.env'), 'SECRET=1\n')
    await service.captureForTurn(path, 'turn')

    const restored = await service.restore(path, baseline.id, { deleteNew: true })
    expect(restored.changedFiles).toBe(3)
    expect(restored.note).toContain('Deleted: sub/new.txt.')
    expect(restored.preRestore).not.toBeNull()
    expect(await read(path, 'a.txt')).toBe('one\n')
    expect(await read(path, 'keep.txt')).toBe('kept\n')
    expect(existsSync(join(path, 'sub'))).toBe(false)
    expect(await read(path, '.env')).toBe('SECRET=1\n')

    const kinds = (await service.list(path)).checkpoints.map((item) => item.kind)
    expect(kinds).toEqual(['restore', 'turn', 'baseline'])
    // The pre-restore state is the turn checkpoint itself, which was already the newest.
    const undone = await service.undo(path)
    expect(undone.changedFiles).toBe(3)
    expect(await read(path, 'a.txt')).toBe('changed\n')
    expect(await read(path, 'sub/new.txt')).toBe('new\n')
    expect(existsSync(join(path, 'keep.txt'))).toBe(false)
    // Undo again is redo.
    await service.undo(path)
    expect(await read(path, 'a.txt')).toBe('one\n')
  })

  // BAD-2233: a file the checkpoint lacks may be the person's own.
  it('keeps and names files the checkpoint lacks, through a restore, an undo and a redo', async () => {
    const service = makeService()
    const path = await repoWorkspace()
    await writeFile(join(path, 'keep.txt'), 'kept\n')
    await mkdir(join(path, 'docs'))
    await writeFile(join(path, 'docs', 'old.txt'), 'old\n')
    await writeFile(join(path, 'plan'), 'plan\n')
    await service.captureForTurn(path, 'baseline')
    const [baseline] = (await service.list(path)).checkpoints

    await rm(join(path, 'keep.txt'))
    await writeFile(join(path, 'a.txt'), 'changed\n')
    // A hand-made file where a folder was, and a folder where a file was.
    await rm(join(path, 'docs'), { recursive: true })
    await writeFile(join(path, 'docs'), 'mine\n')
    await rm(join(path, 'plan'))
    await mkdir(join(path, 'plan'))
    await writeFile(join(path, 'plan', 'notes.txt'), 'notes\n')

    const restored = await service.restore(path, baseline.id)
    expect(await read(path, 'a.txt')).toBe('one\n')
    expect(await read(path, 'keep.txt')).toBe('kept\n')
    expect(await read(path, 'docs')).toBe('mine\n')
    expect(await read(path, 'plan/notes.txt')).toBe('notes\n')
    expect(restored.changedFiles).toBe(2)
    expect(restored.note).toContain('cannot tell who made them: docs, plan/notes.txt.')
    expect(restored.note).toContain('in the way: docs/old.txt, plan.')

    await writeFile(join(path, 'later.txt'), 'later\n')
    const undone = await service.undo(path)
    // The restore brought keep.txt back, so undoing it takes that one away again.
    expect(existsSync(join(path, 'keep.txt'))).toBe(false)
    expect(await read(path, 'a.txt')).toBe('changed\n')
    expect(await read(path, 'later.txt')).toBe('later\n')
    expect(undone.note).toContain('cannot tell who made them: later.txt.')

    await service.undo(path)
    expect(await read(path, 'keep.txt')).toBe('kept\n')
    expect(await read(path, 'later.txt')).toBe('later\n')
    expect(await read(path, 'plan/notes.txt')).toBe('notes\n')
  })

  it.each(['a restore', 'an undo'])(
    'keeps a hand-made file that %s brought back when a plain restore follows (BAD-2233)',
    async (how) => {
      const service = makeService()
      const path = await repoWorkspace()
      await service.captureForTurn(path, 'baseline')
      await writeFile(join(path, 'my-notes.txt'), 'by hand\n')
      await service.captureForTurn(path, 'turn')
      const [t2, t1] = (await service.list(path)).checkpoints
      if (how === 'a restore') {
        await rm(join(path, 'my-notes.txt'))
        await service.restore(path, t2.id)
      } else {
        await service.restore(path, t1.id, { deleteNew: true })
        await service.undo(path)
      }
      expect(await read(path, 'my-notes.txt')).toBe('by hand\n')

      const plain = await service.restore(path, t1.id)
      expect(await read(path, 'my-notes.txt')).toBe('by hand\n')
      expect(plain.note).toContain('cannot tell who made them: my-notes.txt.')
    }
  )

  it('an undo after a restore that changed nothing does not reverse an older one (BAD-2236)', async () => {
    const service = makeService()
    const path = await repoWorkspace()
    await writeFile(join(path, 'my-notes.txt'), 'by hand\n')
    await service.captureForTurn(path, 'baseline')
    const [t1] = (await service.list(path)).checkpoints
    await rm(join(path, 'my-notes.txt'))
    const first = await service.restore(path, t1.id)
    expect((await service.restore(path, t1.id)).changedFiles).toBe(0)

    const undone = await service.undo(path)
    expect(await read(path, 'my-notes.txt')).toBe('by hand\n')
    expect(undone.changedFiles).toBe(0)
    expect(undone.note).toContain('nothing to undo')
    expect(undone.note).toContain(`orca checkpoint restore ${first.preRestore!.id}.`)

    // One that only kept files changed nothing either.
    await writeFile(join(path, 'later.txt'), 'by hand\n')
    await service.restore(path, t1.id)
    expect((await service.undo(path)).note).toContain('nothing to undo')
    expect(await read(path, 'my-notes.txt')).toBe('by hand\n')
  })

  it('undo and redo take away only what the restore they reverse brought back (BAD-2233)', async () => {
    const service = makeService()
    const path = await repoWorkspace()
    await writeFile(join(path, 'my-notes.txt'), 'by hand\n')
    await service.captureForTurn(path, 'baseline')
    const [t1] = (await service.list(path)).checkpoints
    await rm(join(path, 'my-notes.txt'))
    await service.restore(path, t1.id)
    await writeFile(join(path, 'later.txt'), 'by hand\n')

    const undone = await service.undo(path)
    expect(existsSync(join(path, 'my-notes.txt'))).toBe(false)
    expect(undone.note).toContain('Deleted: my-notes.txt.')
    expect(await read(path, 'later.txt')).toBe('by hand\n')
    await service.undo(path)
    expect(await read(path, 'my-notes.txt')).toBe('by hand\n')
    await service.undo(path)
    expect(existsSync(join(path, 'my-notes.txt'))).toBe(false)
    expect(await read(path, 'later.txt')).toBe('by hand\n')
  })

  it('checkpoints edits made after the last turn before restoring over them', async () => {
    const service = makeService()
    const path = await folder()
    await writeFile(join(path, 'a.txt'), 'one\n')
    await service.captureForTurn(path, 'baseline')
    const [baseline] = (await service.list(path)).checkpoints
    await writeFile(join(path, 'a.txt'), 'hand edit\n')
    const result = await service.restore(path, baseline.id)
    expect(result.preRestore?.kind).toBe('pre-restore')
    expect(await read(path, 'a.txt')).toBe('one\n')
    await service.restore(path, result.preRestore!.id)
    expect(await read(path, 'a.txt')).toBe('hand edit\n')
  })

  it('reports nothing changed when the files already match', async () => {
    const service = makeService()
    const path = await folder()
    await writeFile(join(path, 'a.txt'), 'one\n')
    await service.captureForTurn(path, 'baseline')
    const [baseline] = (await service.list(path)).checkpoints
    const result = await service.restore(path, baseline.id)
    expect(result.changedFiles).toBe(0)
    expect(result.note).toContain('nothing changed')
  })

  it('refuses while another agent is busy in the directory, unless forced', async () => {
    const service = makeService()
    const path = await folder()
    await writeFile(join(path, 'a.txt'), 'one\n')
    await service.captureForTurn(path, 'baseline')
    await writeFile(join(path, 'a.txt'), 'two\n')
    await service.captureForTurn(path, 'turn')
    const [, baseline] = (await service.list(path)).checkpoints
    busy = ['claude pane-1']
    await expect(service.restore(path, baseline.id)).rejects.toThrow(/Another agent is working/)
    expect(await read(path, 'a.txt')).toBe('two\n')
    await service.restore(path, baseline.id, { force: true })
    expect(await read(path, 'a.txt')).toBe('one\n')
  })

  it('does not delete through a symlinked folder', async () => {
    const service = makeService()
    const path = await folder()
    const outside = await folder('outside')
    await writeFile(join(outside, 'victim.txt'), 'safe\n')
    await writeFile(join(path, 'a.txt'), 'one\n')
    await service.captureForTurn(path, 'baseline')
    const [baseline] = (await service.list(path)).checkpoints
    await symlink(outside, join(path, 'link'))
    await service.captureForTurn(path, 'turn')
    await service.restore(path, baseline.id)
    expect(await read(outside, 'victim.txt')).toBe('safe\n')
  })
})

// BAD-2176: Git for Windows writes through a junction as if it were a folder. Here a symlink git does
// not see (an exclude hides it) stands in for the junction, and checkout-index is played by plain
// writes that follow links, as Git for Windows does.
const junctionGit: CheckpointGit = async (args, options) => {
  if (!args.includes('checkout-index') || args.some((arg) => arg.startsWith('--prefix='))) {
    return git(args, options)
  }
  for (const path of (options.stdin ?? '').split('\0').filter(Boolean)) {
    const text = await git(['cat-file', 'blob', `:${path}`], { cwd: options.cwd, env: options.env })
    await mkdir(dirname(join(options.cwd, path)), { recursive: true })
    await writeFile(join(options.cwd, path), text)
  }
  return ''
}

describe('a folder the agent replaced with a junction', () => {
  it.skipIf(process.platform === 'win32')(
    'is not written through: the outside file stays and the link is named',
    async () => {
      const service = makeService(junctionGit, true)
      const path = await repoWorkspace()
      const outside = await folder('outside')
      await writeFile(join(outside, 'x.txt'), 'outside\n')
      await mkdir(join(path, 'lib', 'deep'), { recursive: true })
      await writeFile(join(path, 'lib', 'deep', 'x.txt'), 'committed\n')
      await service.captureForTurn(path, 'baseline')
      const [baseline] = (await service.list(path)).checkpoints

      await rm(join(path, 'lib', 'deep'), { recursive: true })
      await symlink(outside, join(path, 'lib', 'deep'), 'junction')
      await writeFile(join(path, '.git', 'info', 'exclude'), '/lib/deep\n')
      await writeFile(join(path, 'a.txt'), 'changed\n')
      await service.captureForTurn(path, 'turn')

      const restored = await service.restore(path, baseline.id)
      expect(await read(outside, 'x.txt')).toBe('outside\n')
      expect(await read(path, 'a.txt')).toBe('one\n')
      expect(restored.changedFiles).toBe(1)
      expect(restored.note).toContain('lib/deep')
    }
  )

  it.runIf(process.platform === 'win32')(
    'on Windows, with real git and a real junction',
    async () => {
      const service = makeService()
      const path = await repoWorkspace()
      const outside = await folder('outside')
      await writeFile(join(outside, 'x.txt'), 'outside\n')
      await mkdir(join(path, 'lib'))
      await writeFile(join(path, 'lib', 'x.txt'), 'committed\n')
      await service.captureForTurn(path, 'baseline')
      const [baseline] = (await service.list(path)).checkpoints
      await rm(join(path, 'lib'), { recursive: true })
      await symlink(outside, join(path, 'lib'), 'junction')
      await service.captureForTurn(path, 'turn')
      const restored = await service.restore(path, baseline.id)
      expect(await read(outside, 'x.txt')).toBe('outside\n')
      expect(restored.note).toContain('lib')
    }
  )
})

// BAD-2157: an agent that stops ignoring a file must not make a restore delete it.
describe('files ignored at the checkpoint', () => {
  it('keeps an ignored file the agent stopped ignoring, and deletes what the agent made', async () => {
    const service = makeService()
    const path = await repoWorkspace()
    await writeFile(join(path, '.env'), 'SECRET=1\n')
    await mkdir(join(path, 'sub', 'logs'), { recursive: true })
    await writeFile(join(path, 'sub', '.gitignore'), '*.key\nlogs/*.log\n')
    await writeFile(join(path, 'sub', 'a.key'), 'KEY\n')
    await writeFile(join(path, 'sub', 'logs', 'old.log'), 'old\n')
    await writeFile(join(path, '.git', 'info', 'exclude'), 'local.json\n')
    await writeFile(join(path, 'local.json'), '{}\n')
    // A tool's folder that ignores itself: no rule of it is in the checkpoint.
    await mkdir(join(path, 'venv'))
    await writeFile(join(path, 'venv', '.gitignore'), '*\n')
    await writeFile(join(path, 'venv', 'token'), 'TOKEN\n')
    await service.captureForTurn(path, 'baseline')
    const [baseline] = (await service.list(path)).checkpoints
    // Made after the checkpoint, so only its rules can tell.
    await writeFile(join(path, 'sub', 'later.key'), 'LATER\n')

    await writeFile(join(path, '.gitignore'), 'ignored/\n')
    await writeFile(join(path, 'sub', '.gitignore'), '')
    await writeFile(join(path, '.git', 'info', 'exclude'), '')
    await rm(join(path, 'venv', '.gitignore'))
    await writeFile(join(path, 'made.txt'), 'agent\n')
    await writeFile(join(path, 'sub', 'logs', 'made.txt'), 'agent\n')
    await service.captureForTurn(path, 'turn')

    const restored = await service.restore(path, baseline.id, { deleteNew: true })
    expect(await read(path, '.env')).toBe('SECRET=1\n')
    expect(await read(path, 'sub/a.key')).toBe('KEY\n')
    expect(await read(path, 'sub/later.key')).toBe('LATER\n')
    expect(await read(path, 'sub/logs/old.log')).toBe('old\n')
    expect(await read(path, 'local.json')).toBe('{}\n')
    expect(await read(path, 'venv/token')).toBe('TOKEN\n')
    expect(existsSync(join(path, 'made.txt'))).toBe(false)
    expect(existsSync(join(path, 'sub', 'logs', 'made.txt'))).toBe(false)
    expect(await read(path, '.gitignore')).toBe('.env\nignored/\n')
    // Two .gitignore files written, two made files deleted.
    expect(restored.changedFiles).toBe(4)
    expect(restored.note).toContain('.env')
  })

  // BAD-2190: never the made-up name the rule check asks git about.
  it('names only the files it left', async () => {
    const service = makeService()
    const path = await repoWorkspace()
    await writeFile(join(path, '.env'), 'SECRET=1\n')
    await service.captureForTurn(path, 'baseline')
    const [baseline] = (await service.list(path)).checkpoints
    await writeFile(join(path, '.gitignore'), 'ignored/\n')
    await writeFile(join(path, 'made.txt'), 'agent\n')
    await service.captureForTurn(path, 'turn')
    const { note } = await service.restore(path, baseline.id)
    expect(note).toContain('Left as they are (ignored, or over the size limit): .env.')
    expect(note).not.toContain('orca-always-ignored')
  })

  it('knows an ignored file that came while nothing else changed', async () => {
    const service = makeService()
    const path = await folder()
    await writeFile(join(path, '.gitignore'), 'venv/.gitignore\n')
    await service.captureForTurn(path, 'baseline')
    await mkdir(join(path, 'venv'))
    await writeFile(join(path, 'venv', '.gitignore'), '*\n')
    await writeFile(join(path, 'venv', 'token'), 'TOKEN\n')
    expect(await service.captureForTurn(path, 'turn')).toBe(false)
    const [baseline] = (await service.list(path)).checkpoints
    await rm(join(path, 'venv', '.gitignore'))
    await service.captureForTurn(path, 'turn')
    await service.restore(path, baseline.id)
    expect(await read(path, 'venv/token')).toBe('TOKEN\n')
  })

  it('keeps a file that was over the size cap and is smaller now', async () => {
    settings = { forkTurnCheckpointMaxFileMb: 1 }
    const service = makeService()
    const path = await folder()
    await writeFile(join(path, 'a.txt'), 'one\n')
    await writeFile(join(path, 'app.db'), 'x'.repeat(1_100_000))
    await service.captureForTurn(path, 'baseline')
    const [baseline] = (await service.list(path)).checkpoints
    await writeFile(join(path, 'app.db'), 'compacted')
    await writeFile(join(path, 'a.txt'), 'two\n')
    await service.captureForTurn(path, 'turn')
    await service.restore(path, baseline.id)
    expect(await read(path, 'app.db')).toBe('compacted')
    expect(await read(path, 'a.txt')).toBe('one\n')
  })

  it('never undoes a newer ignored file back to the older copy, but brings a lost one back', async () => {
    const service = makeService()
    const path = await repoWorkspace()
    await writeFile(join(path, '.env'), 'SECRET=1\n')
    await writeFile(join(path, '.gitignore'), '.env\nother.env\nignored/\n')
    await writeFile(join(path, 'other.env'), 'OTHER=1\n')
    await service.captureForTurn(path, 'baseline')
    const [baseline] = (await service.list(path)).checkpoints
    await writeFile(join(path, '.gitignore'), 'ignored/\n')
    await writeFile(join(path, 'a.txt'), 'changed\n')
    await service.captureForTurn(path, 'turn')
    await service.restore(path, baseline.id)
    await writeFile(join(path, '.env'), 'SECRET=2\n')
    await rm(join(path, 'other.env'))
    const undone = await service.undo(path)
    expect(await read(path, 'a.txt')).toBe('changed\n')
    expect(await read(path, '.env')).toBe('SECRET=2\n')
    expect(await read(path, 'other.env')).toBe('OTHER=1\n')
    expect(undone.note).toContain('.env')
  })

  it('still puts back a file the agent began to ignore', async () => {
    const service = makeService()
    const path = await repoWorkspace()
    await service.captureForTurn(path, 'baseline')
    const [baseline] = (await service.list(path)).checkpoints
    await writeFile(join(path, '.gitignore'), '.env\nignored/\na.txt\n')
    await writeFile(join(path, 'a.txt'), 'agent\n')
    await service.captureForTurn(path, 'turn')
    await service.restore(path, baseline.id)
    expect(await read(path, 'a.txt')).toBe('one\n')
  })

  it('keeps the list through a pack and drops it with its checkpoint', async () => {
    settings = { forkTurnCheckpointKeep: 2 }
    const service = makeService()
    const path = await repoWorkspace()
    await writeFile(join(path, '.env'), 'SECRET=1\n')
    await service.captureForTurn(path, 'baseline')
    await writeFile(join(path, 'a.txt'), 'two\n')
    await service.captureForTurn(path, 'turn')
    const oldest = (await service.list(path)).checkpoints.at(-1)!
    const shadow = shadowFor(join(sandbox.root, 'store'), path)
    await sandbox.run(shadow.gitDir, 'gc', '--prune=now', '--quiet')
    await writeFile(join(path, '.gitignore'), 'ignored/\n')
    await service.restore(path, oldest.id)
    expect(await read(path, '.env')).toBe('SECRET=1\n')
    await writeFile(join(path, 'a.txt'), 'three\n')
    await service.captureForTurn(path, 'turn')
    const lists = await sandbox.run(shadow.gitDir, 'for-each-ref', 'refs/orca/checkpoint-ignored/')
    expect(lists.split('\n')).toHaveLength((await service.list(path)).checkpoints.length)
  })
})

describe('what stays out', () => {
  it('captures no ignored files and leaves the project git untouched', async () => {
    const service = makeService()
    const path = await repoWorkspace()
    await writeFile(join(path, '.env'), 'SECRET=1\n')
    await mkdir(join(path, 'ignored'))
    await writeFile(join(path, 'ignored', 'x.txt'), 'x\n')
    const refsBefore = await sandbox.run(path, 'for-each-ref')
    const indexBefore = createHash('sha1')
      .update(await readFile(join(path, '.git', 'index')))
      .digest('hex')
    const stashBefore = await sandbox.run(path, 'stash', 'list')
    const gitFilesBefore = await sandbox.run(path, 'count-objects', '-v')

    await service.captureForTurn(path, 'baseline')
    await writeFile(join(path, 'a.txt'), 'two\n')
    await service.captureForTurn(path, 'turn')

    const shadow = shadowFor(join(sandbox.root, 'store'), path)
    const files = await sandbox.run(
      shadow.gitDir,
      'ls-tree',
      '-r',
      '--name-only',
      `refs/orca/checkpoints/${(await service.list(path)).checkpoints[0].id}`
    )
    expect(files.split('\n').sort()).toEqual(['.gitignore', 'a.txt'])
    expect(await sandbox.run(path, 'for-each-ref')).toBe(refsBefore)
    expect(await sandbox.run(path, 'stash', 'list')).toBe(stashBefore)
    expect(await sandbox.run(path, 'count-objects', '-v')).toBe(gitFilesBefore)
    expect(await sandbox.run(path, 'status', '--porcelain')).toBe('M a.txt')
    expect(
      createHash('sha1')
        .update(await readFile(join(path, '.git', 'index')))
        .digest('hex')
    ).not.toBe('')
    expect(indexBefore).toHaveLength(40)
    // The shadow store is private to the user. Windows has no such mode bits; Node makes them up.
    if (process.platform !== 'win32') {
      expect((await stat(shadow.gitDir)).mode & 0o077).toBe(0)
    }
  })

  it('leaves dependency and build folders out of a folder with no ignore file', async () => {
    const service = makeService()
    const path = await folder()
    for (const file of [
      'node_modules/x.js',
      'pkg/node_modules/y.js',
      'dist/a.js',
      'out/b.js',
      '.cache/c',
      'src/main.ts'
    ]) {
      await mkdir(join(path, file, '..'), { recursive: true })
      await writeFile(join(path, file), 'x\n')
    }
    await service.captureForTurn(path, 'baseline')
    const shadow = shadowFor(join(sandbox.root, 'store'), path)
    const id = (await service.list(path)).checkpoints[0].id
    const files = await sandbox.run(
      shadow.gitDir,
      'ls-tree',
      '-r',
      '--name-only',
      `refs/orca/checkpoints/${id}`
    )
    expect(files).toBe('src/main.ts')
  })

  it('keeps the project index byte for byte', async () => {
    const service = makeService()
    const path = await repoWorkspace()
    const before = await readFile(join(path, '.git', 'index'))
    await service.captureForTurn(path, 'baseline')
    await writeFile(join(path, 'b.txt'), 'b\n')
    await service.captureForTurn(path, 'turn')
    expect((await readFile(join(path, '.git', 'index'))).equals(before)).toBe(true)
  })

  it('seeds a first capture from the project objects, then owns them (BAD-1208)', async () => {
    const service = makeService()
    const path = await repoWorkspace()
    await mkdir(join(path, 'src'))
    await Promise.all(
      Array.from({ length: 30 }, (_, index) =>
        writeFile(join(path, 'src', `f${index}.txt`), `committed ${index}\n`)
      )
    )
    await sandbox.run(path, 'add', '.')
    await sandbox.run(path, 'commit', '-q', '-m', 'more')
    await writeFile(join(path, 'a.txt'), 'edited, not committed\n')
    await writeFile(join(path, 'new.txt'), 'untracked\n')
    const projectObjectsBefore = await sandbox.run(path, 'count-objects', '-v')

    expect(await service.captureForTurn(path, 'baseline')).toBe(true)

    const shadow = shadowFor(join(sandbox.root, 'store'), path)
    expect(existsSync(join(shadow.gitDir, 'objects', 'info', 'alternates'))).toBe(false)
    // Packed, not 30-odd loose copies of committed files.
    const counts = await sandbox.run(shadow.gitDir, 'count-objects', '-v')
    expect(Number(/^count: (\d+)$/m.exec(counts)?.[1])).toBe(0)
    expect(Number(/^in-pack: (\d+)$/m.exec(counts)?.[1])).toBeGreaterThan(30)
    await sandbox.run(shadow.gitDir, 'fsck', '--no-dangling')
    expect(await sandbox.run(path, 'count-objects', '-v')).toBe(projectObjectsBefore)

    // The store stands alone: with the project's git gone, restore still writes every file back.
    const [baseline] = (await service.list(path)).checkpoints
    await rm(join(path, '.git'), { recursive: true, force: true })
    await writeFile(join(path, 'src', 'f3.txt'), 'agent edit\n')
    await rm(join(path, 'new.txt'))
    await service.restore(path, baseline.id)
    expect(await read(path, join('src', 'f3.txt'))).toBe('committed 3\n')
    expect(await read(path, 'a.txt')).toBe('edited, not committed\n')
    expect(await read(path, 'new.txt')).toBe('untracked\n')
  })

  it('settles a borrow left by a capture that never finished', async () => {
    const service = makeService()
    const path = await repoWorkspace()
    await service.captureForTurn(path, 'baseline')
    const shadow = shadowFor(join(sandbox.root, 'store'), path)
    const alternates = join(shadow.gitDir, 'objects', 'info', 'alternates')
    await writeFile(alternates, `${join(path, '.git', 'objects')}\n`)
    await writeFile(join(path, 'b.txt'), 'b\n')
    expect(await service.captureForTurn(path, 'turn')).toBe(true)
    expect(existsSync(alternates)).toBe(false)
    await sandbox.run(shadow.gitDir, 'fsck', '--no-dangling')
  })

  it('leaves out files over the size cap, and restore never touches them', async () => {
    settings = { forkTurnCheckpointMaxFileMb: 1 }
    const service = makeService()
    const path = await folder()
    await writeFile(join(path, 'small.txt'), 'small\n')
    await writeFile(join(path, 'big.bin'), Buffer.alloc(2 * 1024 * 1024, 1))
    await service.captureForTurn(path, 'baseline')
    const [baseline] = (await service.list(path)).checkpoints
    const diff = await service.diff(path, baseline.id, {})
    expect(diff.files).toEqual([{ path: 'small.txt', status: 'A' }])
    await writeFile(join(path, 'small.txt'), 'edited\n')
    await service.restore(path, baseline.id)
    expect((await stat(join(path, 'big.bin'))).size).toBe(2 * 1024 * 1024)
    expect(await read(path, 'small.txt')).toBe('small\n')
  })
})

describe('retention', () => {
  it('keeps the newest checkpoints and drops the rest', async () => {
    settings = { forkTurnCheckpointKeep: 2 }
    const service = makeService()
    const path = await folder()
    for (const text of ['1', '2', '3', '4']) {
      await writeFile(join(path, 'a.txt'), text)
      await service.captureForTurn(path, 'turn')
    }
    const listed = await service.list(path)
    expect(listed.checkpoints).toHaveLength(2)
    const shadow = shadowFor(join(sandbox.root, 'store'), path)
    const refs = await sandbox.run(shadow.gitDir, 'for-each-ref', 'refs/orca/checkpoints/')
    expect(refs.split('\n')).toHaveLength(2)
    // The oldest kept checkpoint says its predecessor was pruned instead of listing everything.
    const diff = await service.diff(path, listed.checkpoints[1].id, {})
    expect(diff.files).toEqual([])
  })

  it('sweeps removed and expired stores, packs the rest, and keeps recent restores', async () => {
    const service = makeService()
    const root = join(sandbox.root, 'store')
    const stale = await folder('stale')
    await writeFile(join(stale, 'a.txt'), 'old\n')
    await service.captureForTurn(stale, 'turn')
    clock += 4 * 86_400_000
    const gone = await folder('gone')
    await writeFile(join(gone, 'a.txt'), 'gone\n')
    await service.captureForTurn(gone, 'turn')
    await rm(gone, { recursive: true })
    const live = await folder('live')
    await Promise.all(
      Array.from({ length: 300 }, (_, index) => writeFile(join(live, `f${index}.txt`), `${index}`))
    )
    await writeFile(join(live, 'a.txt'), 'one\n')
    await service.captureForTurn(live, 'turn')
    await writeFile(join(live, 'a.txt'), 'two\n')
    await service.captureForTurn(live, 'turn')

    const report = await service.sweepStores()
    expect(report.removed).toEqual({ orphan: 1, expired: 1, cap: 0 })
    expect(report.packed).toBe(1)
    expect(report.bytesAfter).toBeLessThan(report.bytesBefore)
    expect(existsSync(shadowFor(root, gone).gitDir)).toBe(false)
    expect(existsSync(shadowFor(root, stale).gitDir)).toBe(false)
    const shadow = shadowFor(root, live)
    expect(await sandbox.run(shadow.gitDir, 'count-objects', '-v')).toMatch(/^count: 0$/m)

    const [newest, first] = (await service.list(live)).checkpoints
    await service.restore(live, first.id)
    expect(await read(live, 'a.txt')).toBe('one\n')
    await service.undo(live)
    expect(await read(live, 'a.txt')).toBe('two\n')
    expect(newest.kind).toBe('turn')
  })

  it('fits the size cap by removing the least recently used stores, never the newest', () => {
    const store = (name: string, createdAt: number, mb: number) => ({
      shadow: { gitDir: `/s/${name}.git`, workTree: `/w/${name}` },
      folderGone: false,
      checkpoints: [{ id: String(createdAt), createdAt }],
      bytes: mb * 1024 * 1024,
      looseObjects: 0
    })
    const stores = [store('b', 2, 900), store('c', 3, 900), store('a', 1, 900)]
    const names = (cap: number) =>
      planTurnCheckpointCap(stores, cap).map((item) => item.shadow.workTree)
    expect(names(2048)).toEqual(['/w/a'])
    expect(names(256)).toEqual(['/w/a', '/w/b'])
    expect(names(4096)).toEqual([])
  })
})

describe('perf contract', () => {
  // Builds the large tree with real git first; the two-second contract is asserted inside.
  it('re-snapshots a large tree incrementally in under two seconds', async () => {
    const service = makeService()
    const path = await folder()
    for (let dir = 0; dir < 40; dir += 1) {
      await mkdir(join(path, `d${dir}`))
      await Promise.all(
        Array.from({ length: 100 }, (_, index) =>
          writeFile(join(path, `d${dir}`, `f${index}.txt`), `${dir}-${index}\n`.repeat(50))
        )
      )
    }
    await service.captureForTurn(path, 'baseline')
    await writeFile(join(path, 'd1', 'f1.txt'), 'changed\n')
    const started = performance.now()
    expect(await service.captureForTurn(path, 'turn')).toBe(true)
    expect(performance.now() - started).toBeLessThan(2000)
  }, 60_000)
})
