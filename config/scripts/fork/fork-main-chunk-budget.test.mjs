// BAD-1581: the worker chunk byte budgets (config/build-plugins/main-chunk-budget-guard.ts) are
// checked only by a minified production main build, so fork-sync runs one before it records a
// commit as tested. The v1.4.299 merge went over a budget because shared fork code imported the
// chat projection (BAD-1569); shared fork code is read by the CLI and the workers, so it never
// takes that module, directly or through the stock tab-id helper.
import { globSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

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
