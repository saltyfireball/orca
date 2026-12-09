// BAD-1659: every module the CLI build emits loads once, and the built CLI starts.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cliHelpFailure, emittedModules, loadFailures } from './verify-built-modules-load.mjs'

const dirs = []
function outDir(files) {
  const root = mkdtempSync(path.join(tmpdir(), 'built-modules-'))
  dirs.push(root)
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), text)
  }
  return root
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

// What tsc emits for an import below its load-time use: the const is read before the require.
const LATE_REQUIRE = [
  '"use strict";',
  'exports.Shape = { flag: (0, lazy_1.lazy)(() => true) };',
  'const lazy_1 = require("./lazy");'
].join('\n')

describe('built module load check', () => {
  it('names a module that reads an import before it is initialised, and passes the rest', () => {
    const root = outDir({
      'shared/lazy.js': 'exports.lazy = (make) => make;',
      'shared/shape.js': LATE_REQUIRE,
      'cli/fine.js': 'require("../shared/lazy");'
    })
    expect(emittedModules(root)).toEqual(['cli/fine.js', 'shared/lazy.js', 'shared/shape.js'])
    expect(loadFailures(root)).toEqual([
      {
        file: 'shared/shape.js',
        name: 'ReferenceError',
        message: "Cannot access 'lazy_1' before initialization"
      }
    ])
  })

  it('names a module that fails through an import cycle', () => {
    const root = outDir({
      'cli/a.js': 'const b = require("./b"); exports.a = () => 1;',
      'cli/b.js': 'const a = require("./a"); exports.b = a.a();'
    })
    expect(loadFailures(root).map(({ file, name }) => [file, name])).toEqual([
      ['cli/a.js', 'TypeError']
    ])
  })

  it('names a module that exits while loading, and still lists the rest', () => {
    const root = outDir({
      'main/x/exits.js': 'process.exit(1)',
      'shared/shape.js': LATE_REQUIRE,
      'shared/lazy.js': 'exports.lazy = (make) => make;'
    })
    expect(loadFailures(root).map(({ file, name }) => [file, name])).toEqual([
      ['main/x/exits.js', 'ExitOnLoad'],
      ['shared/shape.js', 'ReferenceError']
    ])
  })

  it('leaves out the CLI entry, tests, fixtures and process and worker entries', () => {
    const root = outDir({
      'cli/index.js': 'process.exit(3)',
      'cli/x.test.js': 'throw new Error()',
      'shared/__fixtures__/f.js': 'throw new Error()',
      'main/a/b-test-fixture.js': 'throw new Error()',
      'main/store-worker-entry.js': 'throw new Error()',
      'main/a/host-supervisor-entry.js': 'process.exit(1)',
      'main/index.js': 'throw new Error()',
      'main/chunks/main-lazy-x.js': 'throw new Error()',
      'main/b/kept.js': '',
      'shared/kept.js': ''
    })
    expect(emittedModules(root)).toEqual(['main/b/kept.js', 'shared/kept.js'])
  })

  it('runs the built CLI and reports a failing start', () => {
    expect(cliHelpFailure(outDir({ 'cli/index.js': 'process.exit(0)' }))).toBeNull()
    expect(
      cliHelpFailure(outDir({ 'cli/index.js': 'console.error("broken start"); process.exit(1)' }))
    ).toMatch(/^exit 1: broken start/)
    expect(cliHelpFailure(outDir({}))).toMatch(/is missing$/)
  })
})
