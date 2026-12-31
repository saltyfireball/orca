// BAD-2313: the merge of v1.4.328 committed fork-pause-all.json and fork-stop-latch.json, with a
// stop that was on, after a late test write had put them at the root. State belongs in a data folder.
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { expect, it } from 'vitest'

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const git = (...args) => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' }).trim()

it('holds no fork state file at the root of the repository', () => {
  expect(git('ls-files', '--', ':(top,glob)fork-*.json*')).toBe('')
})

it('ignores them there, and only there', () => {
  const names = ['fork-pause-all.json', 'fork-stop-latch.json', 'fork-goals.json.1a2b.tmp']
  const ignored = git('check-ignore', '--no-index', ...names, 'src/fork-sample.json')
  expect(ignored.split('\n')).toEqual(names)
})
