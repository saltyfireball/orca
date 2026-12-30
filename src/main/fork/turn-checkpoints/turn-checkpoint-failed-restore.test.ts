// BAD-2268: a checkpoint restore that fails half way, and files a restore could not save first. Real git
// and real file modes in throwaway folders, so it does not run on Windows or as root.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readForkTurnCheckpointSettings } from '#shared/fork/turn-checkpoints'
import { createLostWorkSandbox, type LostWorkSandbox } from '../lost-work/lost-work.test-fixture'
import type { CheckpointGit } from './turn-checkpoint-shadow'
import { createTurnCheckpointService } from './turn-checkpoint-service'

let sandbox: LostWorkSandbox
let git: CheckpointGit
let clock = 1_800_000_000_000

beforeEach(async () => {
  sandbox = await createLostWorkSandbox()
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

function makeService(runner: CheckpointGit = git) {
  return createTurnCheckpointService({
    git: runner,
    root: join(sandbox.root, 'store'),
    config: () => readForkTurnCheckpointSettings({}),
    now: () => (clock += 10),
    busyAgents: () => []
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

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'a restore that fails half way (BAD-2268)',
  () => {
    const locked: string[] = []
    const lock = async (path: string, mode: number) => {
      locked.push(path)
      await chmod(path, mode)
    }
    afterEach(async () => {
      for (const path of locked.splice(0)) {
        await chmod(path, 0o755)
      }
    })

    /** One good restore behind it, then an edit to a.txt and one in a folder that is now read-only. */
    async function failing(service: ReturnType<typeof makeService>) {
      const path = await repoWorkspace()
      await mkdir(join(path, 'ro'))
      await writeFile(join(path, 'a.txt'), 'first\n')
      await writeFile(join(path, 'ro', 'b.txt'), 'first\n')
      await writeFile(join(path, 'gone.txt'), 'first\n')
      await service.captureForTurn(path, 'baseline')
      const [t1] = (await service.list(path)).checkpoints
      await writeFile(join(path, 'a.txt'), 'second\n')
      await service.restore(path, t1.id)
      await writeFile(join(path, 'a.txt'), 'my edit\n')
      await writeFile(join(path, 'ro', 'b.txt'), 'my edit\n')
      await rm(join(path, 'gone.txt'))
      await writeFile(join(path, 'ro', 'new.txt'), 'new\n')
      await lock(join(path, 'ro'), 0o555)
      return { path, id: t1.id }
    }

    it('is what the next undo reverses', async () => {
      const service = makeService()
      const { path, id } = await failing(service)
      await expect(service.restore(path, id)).rejects.toThrow()
      expect(await read(path, 'a.txt')).toBe('first\n')
      await service.undo(path)
      expect(await read(path, 'a.txt')).toBe('my edit\n')
      expect(await read(path, 'ro/b.txt')).toBe('my edit\n')
      expect(existsSync(join(path, 'gone.txt'))).toBe(false)
    })

    it('says what it changed and what it did not', async () => {
      const service = makeService()
      const { path, id } = await failing(service)
      const failed = await service.restore(path, id, { deleteNew: true }).then(
        () => '',
        (error: unknown) => String(error)
      )
      expect(failed).toContain('Changed: a.txt, gone.txt.')
      expect(failed).toContain('Not changed: ro/new.txt, ro/b.txt.')
      expect(failed).toContain('Permission denied')
      expect(failed).toContain('orca checkpoint undo')
      expect(failed).toContain(`orca checkpoint restore ${id}`)
    })

    it('is reversed also when it could not be recorded at its end', async () => {
      let restoring = false
      const service = makeService((args, options) => {
        restoring ||= args.includes('checkout-index')
        return restoring && args.includes('write-tree')
          ? Promise.reject(new Error('fatal: No space left on device'))
          : git(args, options)
      })
      const { path, id } = await failing(makeService())
      await expect(service.restore(path, id)).rejects.toThrow(/may be changed.*a\.txt/i)
      const after = makeService()
      await after.undo(path)
      expect(await read(path, 'a.txt')).toBe('my edit\n')
      expect(existsSync(join(path, 'gone.txt'))).toBe(false)
      expect((await after.list(path)).checkpoints[0].kind).toBe('restore')
    })

    it('counts as the last restore also when it failed before it changed anything', async () => {
      const { path, id } = await failing(makeService())
      const service = makeService((args, options) =>
        args.includes('read-tree') ? Promise.reject(new Error('fatal: no')) : git(args, options)
      )
      await expect(service.restore(path, id)).rejects.toThrow('Nothing was changed')
      expect((await makeService().undo(path)).note).toContain('nothing to undo')
      expect(await read(path, 'a.txt')).toBe('my edit\n')
    })

    it('names a file it cannot read and does not overwrite or delete it', async () => {
      const service = makeService()
      const path = await repoWorkspace()
      await writeFile(join(path, 'secret.txt'), 'first\n')
      await writeFile(join(path, 'a.txt'), 'first\n')
      await writeFile(join(path, 'same.txt'), 'first\n')
      await service.captureForTurn(path, 'baseline')
      const [t1] = (await service.list(path)).checkpoints
      await writeFile(join(path, 'a.txt'), 'second\n')
      await writeFile(join(path, 'secret.txt'), 'second\n')
      await writeFile(join(path, 'made.txt'), 'second\n')
      await service.captureForTurn(path, 'turn')
      for (const name of ['secret.txt', 'made.txt', 'same.txt']) {
        await writeFile(join(path, name), 'not saved\n')
        await lock(join(path, name), 0)
      }
      const result = await service.restore(path, t1.id, { deleteNew: true })
      for (const name of ['secret.txt', 'made.txt', 'same.txt']) {
        expect(result.note).toContain(name)
        await chmod(join(path, name), 0o644)
        expect(await read(path, name)).toBe('not saved\n')
      }
      expect(result.note).toContain('could not read')
      expect(await read(path, 'a.txt')).toBe('first\n')
      expect(result.changedFiles).toBe(1)
    })

    it('does not write over a file in a folder it cannot list', async () => {
      const service = makeService()
      const path = await repoWorkspace()
      await mkdir(join(path, 'dim'))
      await writeFile(join(path, 'dim', 'x.txt'), 'first\n')
      await service.captureForTurn(path, 'baseline')
      const [t1] = (await service.list(path)).checkpoints
      await rm(join(path, 'dim', 'x.txt'))
      await service.captureForTurn(path, 'turn')
      await writeFile(join(path, 'dim', 'x.txt'), 'not saved\n')
      await lock(join(path, 'dim'), 0o311)
      const result = await service.restore(path, t1.id)
      expect(await read(path, 'dim/x.txt')).toBe('not saved\n')
      expect(result.note).toContain('dim/x.txt')
    })
  }
)
