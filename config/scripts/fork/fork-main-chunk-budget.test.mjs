// BAD-1581: the worker chunk byte budgets (config/build-plugins/main-chunk-budget-guard.ts) are
// checked only by a minified production main build, so fork-sync runs one before it records a
// commit as tested. The v1.4.299 merge went over a budget because shared fork code imported the
// chat projection (BAD-1569); shared fork code is read by the CLI and the workers, so it never
// takes that module, directly or through the stock tab-id helper.
import { existsSync, globSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DESKTOP_BOOT_ROOT_SUFFIXES,
  FORBIDDEN_DEFERRED_PLUGIN_MODULE_SUFFIXES
} from '../../build-plugins/main-chunk-classification-rules'

const root = path.resolve(import.meta.dirname, '..', '..', '..')
const read = (file) => readFileSync(path.join(root, file), 'utf8')

const FORBIDDEN = [
  'agent-session/view/structured-agent-session-projection',
  'agent-session/view/structured-agent-session-tab-id'
]

describe('shared fork code stays out of the chat projection', () => {
  it('no non-test file under src/shared/fork imports it', () => {
    const files = globSync('src/shared/fork/**/*.{ts,tsx}', { cwd: root }).filter(
      (file) => !/\.test\.tsx?$/.test(file)
    )
    expect(files.length).toBeGreaterThan(50)
    const offenders = files.flatMap((file) =>
      [...read(file).matchAll(/from\s+'([^']+)'/g)]
        .map((match) => match[1])
        .filter((spec) => FORBIDDEN.some((name) => spec.endsWith(name)))
        .map((spec) => `${file}: ${spec}`)
    )
    expect(offenders).toEqual([])
  })
})

// BAD-2126: the skill kill list took plugin-discovery.ts into the desktop's boot code, which only the
// full main build refused. This follows the same roots and list through the sources' static imports.
function staticImports(file) {
  const statements =
    /^(?:import|export)\s+(?!type\b)(?:([^'";]*?)\sfrom\s+)?'((?:\.|#shared\/)[^']+)'/gm
  return [...read(file).matchAll(statements)]
    .filter(([, names]) => {
      const listed = /^\{([\s\S]*)\}$/.exec(names?.trim() ?? '')?.[1].split(',')
      const named = listed?.map((name) => name.trim()).filter(Boolean)
      return !named?.length || named.some((name) => !name.startsWith('type '))
    })
    .map(([, , spec]) =>
      spec.startsWith('#shared/')
        ? path.join('src', spec.slice(1))
        : path.join(path.dirname(file), spec)
    )
    .flatMap((base) =>
      [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`]
        .filter((name) => existsSync(path.join(root, name)))
        .slice(0, 1)
    )
}

// BAD-2151: the fork's app hooks made the app load 3,404 modules before it was ready.
describe('the fork adds next to nothing to what loads before the app is ready', () => {
  const HOOKS = 'src/main/fork/main-index-hooks.ts'
  // main-index-hooks.ts re-exports it; upstream's index.ts loads it anyway.
  const STARTS = ['src/main/index.ts', 'src/main/startup/quit/main-process-quit.ts']
  const loaded = (follow) => {
    const seen = new Set(STARTS)
    for (const file of seen) {
      for (const next of follow(file) ? staticImports(file) : []) {
        seen.add(next)
      }
    }
    return seen
  }

  it('loads few modules through fork files, and the app hooks only on ready', () => {
    const all = loaded(() => true)
    const upstream = loaded((file) => !file.includes('/fork/'))
    // The walk follows imports, and reaches the file that used to pull the rest in.
    expect(upstream.size).toBeGreaterThan(1000)
    expect(all.has(HOOKS)).toBe(true)
    const throughFork = [...all].filter((file) => !upstream.has(file))
    // 14 on v1.4.326. Move a hook that needs more to main-app-hooks.ts rather than raise this.
    expect(throughFork.length, throughFork.join('\n')).toBeLessThan(40)
  })

  it('has every hook on before index.ts starts the store, the runtime or a window', () => {
    const index = read('src/main/index.ts')
    const waits = index.indexOf('await Promise.all([wslHostsGateReady, forkHooksReady])')
    expect(index).toContain('const forkHooksReady = installMainProcessQuitHandlers()')
    expect(waits).toBeGreaterThan(0)
    expect(index.indexOf('await initializeMainProcessReady(')).toBeGreaterThan(waits)
  })
})

describe('the desktop boot code stays independent of plugins', () => {
  it('imports no deferred plugin module statically, however far down', () => {
    const forbidden = new Set(
      FORBIDDEN_DEFERRED_PLUGIN_MODULE_SUFFIXES.map((name) => name.slice(1))
    )
    const cameFrom = new Map(DESKTOP_BOOT_ROOT_SUFFIXES.map((name) => [name.slice(1), null]))
    const leaks = []
    for (const file of cameFrom.keys()) {
      if (forbidden.has(file)) {
        const trail = []
        for (let at = file; at; at = cameFrom.get(at)) {
          trail.unshift(at)
        }
        leaks.push(trail.join(' -> '))
        continue
      }
      for (const next of staticImports(file)) {
        if (!cameFrom.has(next)) {
          cameFrom.set(next, file)
        }
      }
    }
    // Far more than the roots: the walk follows imports.
    expect(cameFrom.size).toBeGreaterThan(1000)
    expect(leaks).toEqual([])
  })
})

describe('fork-sync builds main before it records a commit as tested', () => {
  const workflow = read('.github/workflows/fork-sync.yml')
  const step = (name) => workflow.indexOf(`- name: ${name}\n`)

  it('runs the minified main build between the fork tests and the tested record', () => {
    const build = step('Main build (chunk budgets)')
    expect(build).toBeGreaterThan(step('Mobile fork tests'))
    expect(build).toBeLessThan(step('Record the commit the fork tests passed on'))
    const body = workflow.slice(build, workflow.indexOf('\n      - name:', build + 1))
    expect(body).toContain('ORCA_ELECTRON_VITE_TARGET: main')
    expect(body).not.toContain('ORCA_UNMINIFIED_MAIN')
    expect(body).toContain('id: main-build')
  })

  it('records the commit only when the build passed', () => {
    const record = workflow.slice(step('Record the commit the fork tests passed on'))
    expect(record).toMatch(/if: steps\.main-build\.outcome == 'success'/)
  })
})
