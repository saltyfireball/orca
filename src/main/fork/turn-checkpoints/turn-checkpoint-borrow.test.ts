// BAD-1208: a store's first capture borrows the project's objects, then packs what it reaches into
// its own pack. Here the project is a partial clone of a local promisor remote (as a laptop's
// shallow, blob-filtered checkout of a large repo is), and the store must end with only the
// workspace's objects: no copy of the project's promisor packs or history, and readable on its own.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createLostWorkSandbox, type LostWorkSandbox } from '../lost-work/lost-work.test-fixture'
import type { CheckpointGit } from './turn-checkpoint-shadow'
import { createTurnCheckpointService, shadowFor } from './turn-checkpoint-service'
import { packStore } from './turn-checkpoint-store'
import { readForkTurnCheckpointSettings } from '../../../shared/fork/turn-checkpoints'

let sandbox: LostWorkSandbox
let git: CheckpointGit
let clock = 1_800_000_000_000

beforeEach(async () => {
  sandbox = await createLostWorkSandbox()
  git = (args, options) =>
    new Promise((resolve, reject) => {
      const child = spawn('git', args, {
        cwd: options.cwd,
        env: {
          PATH: process.env.PATH ?? '',
          HOME: sandbox.root,
          GIT_CONFIG_GLOBAL: sandbox.emptyConfig,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_TERMINAL_PROMPT: '0',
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
      child.stdin.on('error', () => undefined)
      child.stdin.end(options.stdin ?? '')
    })
})

afterEach(async () => {
  await sandbox.dispose()
})

const FILES = 20
const COMMITS = 12

/** A remote whose history is several times its working tree, cloned blob-filtered as the project. */
async function partialCloneProject(): Promise<string> {
  const upstream = join(sandbox.root, 'upstream')
  await sandbox.run(sandbox.root, 'init', '-q', '-b', 'main', upstream)
  await sandbox.run(upstream, 'config', 'uploadpack.allowFilter', 'true')
  for (let commit = 0; commit < COMMITS; commit += 1) {
    // Random content, so neither delta nor zlib can shrink the old versions away.
    for (let file = 0; file < FILES; file += 1) {
      await writeFile(join(upstream, `f${file}.txt`), randomBytes(12_000).toString('base64'))
    }
    await sandbox.run(upstream, 'add', '.')
    await sandbox.run(upstream, 'commit', '-q', '-m', `c${commit}`)
  }
  const project = join(sandbox.root, 'project')
  await sandbox.run(
    sandbox.root,
    'clone',
    '-q',
    '--filter=blob:none',
    '--no-local',
    `file://${upstream}`,
    project
  )
  // Reading old history lazily fetches its blobs into more promisor packs, as daily use does.
  await sandbox.run(project, 'log', '-p', '-q', '--format=%H')
  return project
}

function countOf(counts: string, key: string): number {
  return Number(new RegExp(`^${key}: (\\d+)$`, 'm').exec(counts)?.[1])
}

describe('first capture of a partial clone (BAD-1208)', () => {
  // Real git: a partial clone of a local promisor remote, captured and packed.
  it('packs only what the store reaches, with no promisor pack, and stands alone', async () => {
    const project = await partialCloneProject()
    expect(await sandbox.run(project, 'config', 'remote.origin.promisor')).toBe('true')
    const projectPacks = await readdir(join(project, '.git', 'objects', 'pack'))
    expect(projectPacks.some((name) => name.endsWith('.promisor'))).toBe(true)
    const projectKiB = countOf(await sandbox.run(project, 'count-objects', '-v'), 'size-pack')
    await writeFile(join(project, 'f0.txt'), 'edited, not committed\n')
    await writeFile(join(project, 'new.txt'), 'untracked\n')

    const service = createTurnCheckpointService({
      git,
      root: join(sandbox.root, 'store'),
      config: () => readForkTurnCheckpointSettings({}),
      now: () => (clock += 10),
      busyAgents: () => []
    })
    // ast-grep-ignore: test-no-wall-clock -- times a real git capture for the report below.
    const started = Date.now()
    expect(await service.captureForTurn(project, 'baseline')).toBe(true)
    // ast-grep-ignore: test-no-wall-clock -- times a real git capture for the report below.
    const firstMs = Date.now() - started

    const shadow = shadowFor(join(sandbox.root, 'store'), project)
    expect(existsSync(join(shadow.gitDir, 'objects', 'info', 'alternates'))).toBe(false)
    const packs = await readdir(join(shadow.gitDir, 'objects', 'pack'))
    expect(packs.filter((name) => name.endsWith('.promisor'))).toEqual([])
    expect(packs.filter((name) => name.endsWith('.pack'))).toHaveLength(1)

    // Exactly the objects the store reaches, all in its own pack: none of the project's history.
    const counts = await sandbox.run(shadow.gitDir, 'count-objects', '-v')
    const reached = (
      await sandbox.run(shadow.gitDir, 'rev-list', '--objects', '--all', '--indexed-objects')
    ).split('\n').length
    expect(countOf(counts, 'count')).toBe(0)
    expect(countOf(counts, 'in-pack')).toBe(reached)
    // The working tree is one version of 20 files out of 12; the store is about that one version.
    const storeKiB = countOf(counts, 'size-pack')
    console.info(
      `[BAD-1208] first capture ${firstMs} ms; store ${storeKiB} KiB, project ${projectKiB} KiB`
    )
    expect(storeKiB).toBeLessThan(projectKiB / 4)
    expect(storeKiB).toBeLessThan(((FILES * 16_000) / 1024) * 1.5)
    await sandbox.run(shadow.gitDir, 'fsck', '--no-dangling')

    // A later capture and a rewind read every object with the borrow gone and the project's git gone.
    await writeFile(join(project, 'f1.txt'), 'agent edit\n')
    expect(await service.captureForTurn(project, 'turn')).toBe(true)
    const [, baseline] = (await service.list(project)).checkpoints
    expect(baseline.kind).toBe('baseline')
    const f1 = await sandbox.run(project, 'show', 'HEAD:f1.txt')
    await rm(join(project, '.git'), { recursive: true, force: true })
    await rm(join(project, 'new.txt'))
    await service.restore(project, baseline.id)
    expect(await readFile(join(project, 'f1.txt'), 'utf8')).toBe(f1)
    expect(await readFile(join(project, 'f0.txt'), 'utf8')).toBe('edited, not committed\n')
    expect(await readFile(join(project, 'new.txt'), 'utf8')).toBe('untracked\n')
    await sandbox.run(shadow.gitDir, 'fsck', '--no-dangling')
  }, 60_000)

  // Real git: a partial clone of a local promisor remote, captured and packed.
  it('gc drops a promisor pack an earlier build copied in, and waits while a borrow is open', async () => {
    const project = await partialCloneProject()
    const service = createTurnCheckpointService({
      git,
      root: join(sandbox.root, 'store'),
      config: () => readForkTurnCheckpointSettings({}),
      now: () => (clock += 10),
      busyAgents: () => []
    })
    expect(await service.captureForTurn(project, 'baseline')).toBe(true)
    const shadow = shadowFor(join(sandbox.root, 'store'), project)
    const packDir = join(shadow.gitDir, 'objects', 'pack')
    const alternates = join(shadow.gitDir, 'objects', 'info', 'alternates')
    const ownKiB = countOf(await sandbox.run(shadow.gitDir, 'count-objects', '-v'), 'size-pack')

    // What the earlier build did: repack -a with the borrow in place, then drop the borrow.
    await writeFile(alternates, `${join(project, '.git', 'objects')}\n`)
    await sandbox.run(shadow.gitDir, 'repack', '-a', '-d', '-q', '--window=0')
    const copied = await readdir(packDir)
    expect(copied.some((name) => name.endsWith('.promisor'))).toBe(true)

    // While borrowing, the sweep's gc leaves the store alone.
    await packStore(git, shadow)
    expect(await readdir(packDir)).toEqual(copied)

    await rm(alternates)
    await packStore(git, shadow)
    expect((await readdir(packDir)).filter((name) => name.endsWith('.promisor'))).toEqual([])
    const afterKiB = countOf(await sandbox.run(shadow.gitDir, 'count-objects', '-v'), 'size-pack')
    expect(afterKiB).toBeLessThan(ownKiB * 1.5)
    await sandbox.run(shadow.gitDir, 'fsck', '--no-dangling')
  }, 60_000)
})
