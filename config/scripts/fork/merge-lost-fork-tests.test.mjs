import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { lostInMerge } from './merge-lost-fork-tests.mjs'

let root = ''
const git = (...args) =>
  execFileSync(
    'git',
    ['-c', 'user.name=T', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args],
    { cwd: root, encoding: 'utf8' }
  ).trim()
const write = (file, text) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}
const commit = (message) => {
  git('add', '-A')
  git('commit', '-q', '-m', message)
  return git('rev-parse', 'HEAD')
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'merge-lost-'))
  git('init', '-q')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

it("names the fork's lines a merge dropped, and not what moved, stayed or was upstream's", () => {
  for (const name of ['gone', 'moved', 'cut', 'kept', 'theirs']) {
    write(`src/a/${name}.test.ts`, `it('${name} upstream')\n`)
  }
  commit('upstream')
  git('tag', 'v1.4.9')
  for (const name of ['gone', 'moved', 'cut', 'kept']) {
    write(`src/a/${name}.test.ts`, `it('${name} upstream')\nit('${name} fork case')\n`)
  }
  write('src/fork/own.test.ts', "it('own fork case')\n")
  const before = commit('fork')
  git('tag', 'v1.4.9001')
  // The merged tree: upstream's test cut, one move, and one file taken as upstream has it.
  for (const name of ['gone', 'moved', 'theirs']) {
    rmSync(path.join(root, `src/a/${name}.test.ts`))
  }
  rmSync(path.join(root, 'src/fork/own.test.ts'))
  write('src/b/moved.test.ts', "it('moved upstream')\nit('moved fork case')\n")
  write('src/a/cut.test.ts', "it('cut upstream')\n")
  commit('merged')

  expect(lostInMerge(root, before)).toEqual([
    { file: 'src/a/cut.test.ts', removed: false, lines: ["it('cut fork case')"] },
    { file: 'src/a/gone.test.ts', removed: true, lines: ["it('gone fork case')"] },
    { file: 'src/fork/own.test.ts', removed: true, lines: ["it('own fork case')"] }
  ])
})
