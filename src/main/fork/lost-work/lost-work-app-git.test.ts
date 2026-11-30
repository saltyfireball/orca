// BAD-1207: the fork's sweeps name themselves on every git span they spawn. Real git, real runner.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { setActiveSink } from '../../observability/tracer'
import { readWorkerArchiveLanding } from '../worker-archive/worker-archive-git'
import { appLostWorkGit } from './lost-work-app-git'

type SpanRecord = { name?: string; attributes?: Record<string, unknown> }
const records: SpanRecord[] = []
let root: string
let dir: string
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fork-git-cause-'))
  dir = join(root, 'work')
  git(root, 'init', '-q', '--bare', 'upstream.git')
  git(root, 'init', '-q', '-b', 'main', 'work')
  git(dir, 'config', 'user.email', 't@t.test')
  git(dir, 'config', 'user.name', 't')
  git(dir, 'config', 'commit.gpgsign', 'false')
  writeFileSync(join(dir, 'a.txt'), 'a')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'one')
  git(dir, 'remote', 'add', 'origin', join(root, 'upstream.git'))
  git(dir, 'push', '-q', 'origin', 'main')
  git(dir, 'remote', 'set-head', 'origin', 'main')
  git(dir, 'switch', '-q', '-c', 'topic')
  writeFileSync(join(dir, 'b.txt'), 'b')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'two')
  setActiveSink({ push: (record: SpanRecord) => records.push(record), flush() {}, close() {} })
})

afterEach(() => {
  setActiveSink(null)
  records.length = 0
  rmSync(root, { recursive: true, force: true })
})

it('names the worker archive on every git span of a landing read', async () => {
  const landing = await readWorkerArchiveLanding(
    appLostWorkGit('worker-archive'),
    dir,
    undefined,
    undefined,
    { gh: null }
  )
  expect(landing).toBeTruthy()
  const spans = records.filter((record) => record.name === 'git.exec')
  // remote, symbolic-ref, rev-parse, cherry, status and the rest: the whole read, not one call.
  expect(spans.length).toBeGreaterThan(5)
  expect(new Set(spans.map((span) => span.attributes?.['git.caller']))).toEqual(
    new Set(['worker-archive'])
  )
  expect(new Set(spans.map((span) => span.attributes?.['git.operation']))).toEqual(
    new Set(['cleanup'])
  )
})
