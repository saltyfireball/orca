// BAD-1659: every module the CLI build emits loads once, and the built CLI starts.
// BAD-1672: process and worker entries, and the server template's child bundles, run one by one.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MAIN_BUILD_ENTRY_POINTS } from '../../build-plugins/main-build-entry-points'
import {
  cliHelpFailure,
  emittedModules,
  entryFailures,
  loadFailures,
  orcadTemplateChildren,
  ENTRY_EXPECTED_FAULTS,
  orcadTemplateFailures,
  PROCESS_ENTRIES,
  REPO_ROOT
} from './verify-built-modules-load.mjs'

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

  it('leaves out the CLI entry, tests, fixtures, the named process entries and the bundles', () => {
    const [entry] = PROCESS_ENTRIES
    const root = outDir({
      'cli/index.js': 'process.exit(3)',
      'cli/x.test.js': 'throw new Error()',
      'shared/__fixtures__/f.js': 'throw new Error()',
      'main/a/b-test-fixture.js': 'throw new Error()',
      [entry.file]: 'throw new Error("must run on a worker thread")',
      'main/index.js': 'throw new Error()',
      'main/chunks/main-lazy-x.js': 'throw new Error()',
      'main/b/kept.js': '',
      // A name ending in -entry is no exemption: only PROCESS_ENTRIES run apart.
      'shared/file-listing/directory-entry.js': '',
      'shared/kept.js': ''
    })
    expect(emittedModules(root)).toEqual([
      'main/b/kept.js',
      'shared/file-listing/directory-entry.js',
      'shared/kept.js'
    ])
  })

  it('names a worker entry that is not in PROCESS_ENTRIES by its guard', () => {
    const root = outDir({
      'main/new/new-worker-entry.js': 'throw new Error("New worker must run on a worker thread")'
    })
    expect(loadFailures(root)).toEqual([
      {
        file: 'main/new/new-worker-entry.js',
        name: 'Error',
        message: 'New worker must run on a worker thread'
      }
    ])
  })

  it('runs each process entry alone: its own guard or an exit passes, a fault in a worker-only import fails', () => {
    const root = outDir({
      'shared/lazy.js': 'exports.lazy = (make) => make;',
      'main/w/worker-only.js': LATE_REQUIRE.replace('./lazy', '../../shared/lazy'),
      'main/w/broken-worker-entry.js': [
        'require("./worker-only");',
        'if (!require("node:worker_threads").parentPort) throw new Error("must run on a worker thread");'
      ].join('\n'),
      'main/w/guarded-worker-entry.js': [
        'require("../../shared/lazy");',
        'if (!require("node:worker_threads").parentPort) throw new Error("must run on a worker thread");'
      ].join('\n'),
      'main/w/import-throws-entry.js': 'require("./throws");',
      'main/w/throws.js': 'throw new Error("not the entry\'s guard")',
      'main/w/exits-entry.js': 'process.exit(0)',
      'main/w/serves-entry.js': 'setInterval(() => {}, 1000)'
    })
    const entries = [
      'main/w/broken-worker-entry.js',
      'main/w/guarded-worker-entry.js',
      'main/w/import-throws-entry.js',
      'main/w/exits-entry.js',
      'main/w/serves-entry.js',
      'main/w/gone-entry.js'
    ].map((file) => ({ file, reason: 'fixture' }))
    expect(entryFailures(root, entries)).toEqual([
      {
        file: 'main/w/broken-worker-entry.js',
        message: "ReferenceError: Cannot access 'lazy_1' before initialization"
      },
      {
        file: 'main/w/import-throws-entry.js',
        message: "Error: not the entry's guard"
      },
      { file: 'main/w/gone-entry.js', message: 'missing' }
    ])
  })

  it('checks the server template: each child bundle alone and the CLI --help', () => {
    // What esbuild emits for an import cycle a child reaches: the binding is read before it is set.
    const cycle =
      'var b = a();\nfunction a() { return c; }\nvar c = 1;\nlet d = e();\nfunction e() { return f; }\nlet f = 1;'
    const root = outDir({
      'guarded-worker-entry.js': 'throw new Error("Worker requires a parent")',
      'cycle-worker-entry.js': cycle,
      'claude-conversation-fork-worker-entry.js': 'null.kind',
      'out/cli/index.js': 'process.exit(0)'
    })
    expect(
      orcadTemplateFailures(root, [
        'claude-conversation-fork-worker-entry.js',
        'cycle-worker-entry.js',
        'guarded-worker-entry.js'
      ])
    ).toEqual([
      {
        file: 'cycle-worker-entry.js',
        message: "ReferenceError: Cannot access 'f' before initialization"
      }
    ])
    expect(orcadTemplateFailures(outDir({}), [])).toEqual([
      {
        file: 'out/cli/index.js --help',
        message: expect.stringMatching(/is missing$/)
      }
    ])
  })

  it('takes the server children from the list build-orcad.mjs builds', async () => {
    const children = await orcadTemplateChildren()
    expect(children).toContain('daemon-entry.js')
    expect(children).toContain('fork-token-usage-worker-entry.js')
    for (const { file } of ENTRY_EXPECTED_FAULTS) {
      expect(children).toContain(file)
    }
  })

  it('names process entries that are still in the source', () => {
    for (const { source } of PROCESS_ENTRIES) {
      expect(existsSync(path.join(REPO_ROOT, source)), source).toBe(true)
    }
  })

  // BAD-1701: the release failed with "(process entry): missing" because the list named tsc's
  // out/main path, which build:electron-vite empties after build:cli. Each entry must sit where
  // the last build step that writes its folder puts it.
  it('names each process entry where the full build leaves it', () => {
    const bundleSources = new Map(
      Object.entries(MAIN_BUILD_ENTRY_POINTS).map(([name, source]) => [
        `main/${name}.js`,
        path.relative(REPO_ROOT, source).replaceAll('\\', '/')
      ])
    )
    for (const { file, source } of PROCESS_ENTRIES) {
      if (source.startsWith('src/main/')) {
        expect(bundleSources.get(file), file).toBe(source)
      } else {
        expect(file).toBe(source.replace(/^src\//, '').replace(/\.ts$/, '.js'))
      }
    }
  })

  it('lists every src/main entry the CLI build emits by path', () => {
    const cliConfig = readFileSync(path.join(REPO_ROOT, 'config/tsconfig.cli.json'), 'utf8')
    const cliMainEntries = [...cliConfig.matchAll(/"\.\.\/(src\/main\/[^"*]+-entry\.ts)"/g)].map(
      (found) => found[1]
    )
    expect(cliMainEntries.length).toBeGreaterThan(0)
    const sources = PROCESS_ENTRIES.map(({ source }) => source)
    for (const entry of cliMainEntries) {
      expect(sources, entry).toContain(entry)
    }
  })

  it('runs the built CLI and reports a failing start', () => {
    expect(cliHelpFailure(outDir({ 'cli/index.js': 'process.exit(0)' }))).toBeNull()
    expect(
      cliHelpFailure(
        outDir({
          'cli/index.js': 'console.error("broken start"); process.exit(1)'
        })
      )
    ).toMatch(/^exit 1: broken start/)
    expect(cliHelpFailure(outDir({}))).toMatch(/is missing$/)
  })
})

// BAD-1672: the Linux tarballs (and the Mac app) ship the template the fork job builds; the check
// runs on those bytes after the build and before the upload the tarball lanes download.
describe('fork sync runs the server bundle check', () => {
  it('in the fork template job, between its build and its upload', () => {
    const workflow = readFileSync(path.join(REPO_ROOT, '.github/workflows/fork-sync.yml'), 'utf8')
    const start = workflow.indexOf('\n  orcad-template-fork:\n')
    const job = workflow.slice(start, workflow.indexOf('\n  # ', start + 1))
    const build = job.indexOf('run: pnpm build:orcad-template')
    const check = job.indexOf(
      'run: node config/scripts/fork/verify-built-modules-load.mjs --orcad-template out/orcad-template'
    )
    const upload = job.indexOf('name: orcad-template-fork')
    expect(build).toBeGreaterThan(0)
    expect(check).toBeGreaterThan(build)
    expect(upload).toBeGreaterThan(check)
  })
})
