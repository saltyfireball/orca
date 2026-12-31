// BAD-2335: the desktop build compiles the CLI and then replaces out/main with the app's own bundle, so
// a src/main module the CLI loads is gone unless it is one of CLI_MAIN_ENTRY_NAMES. build:cli, typecheck
// and build:electron-vite all pass without it; only `pnpm build:desktop` and the packaged `orca` fail.
import { globSync, readFileSync } from 'node:fs'
import { join, posix, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { CLI_MAIN_ENTRY_NAMES } from '../../build-plugins/cli-main-entry-names'

const ROOT = resolve(import.meta.dirname, '../../..')
// Whole statements, so `import type` and a list of only `type` names stay out: they leave no require.
const STATIC = /^(?:import|export)\s+(?!type\b)(?:([^'";]*?)\s+from\s+)?'([^']+)'/gm
const DYNAMIC = /\b(?:import|require)\(\s*'([^']+)'\s*\)/g

const onlyTypes = (names = '') => {
  const list = /^\{([\s\S]*)\}$/.exec(names.trim())?.[1]
  const items = list
    ?.split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  return Boolean(items?.length) && items.every((item) => item.startsWith('type '))
}

/** The src/main modules a source file loads when it runs, without `src/main/` and extension. */
function mainModules(file, source) {
  const specifiers = [
    ...[...source.matchAll(STATIC)].filter(([, names]) => !onlyTypes(names)).map((m) => m[2]),
    ...[...source.matchAll(DYNAMIC)].map((m) => m[1])
  ]
  return specifiers
    .filter((specifier) => specifier.startsWith('.'))
    .map((specifier) => posix.join(posix.dirname(file), specifier))
    .filter((path) => path.startsWith('src/main/'))
    .map((path) => path.slice('src/main/'.length).replace(/\.[jt]s$/, ''))
}

it('the CLI loads only src/main modules the desktop build keeps', () => {
  const files = globSync('src/{cli,shared}/**/*.ts', { cwd: ROOT })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => !/\.test\.|test-fixture|\/testing\/|^src\/cli\/bot-\w+-eval\//.test(file))
  const lost = files.flatMap((file) =>
    mainModules(file, readFileSync(join(ROOT, file), 'utf8'))
      .filter((name) => !CLI_MAIN_ENTRY_NAMES.includes(name))
      .map((name) => `${file} loads src/main/${name}`)
  )
  expect(files.length).toBeGreaterThan(1_000)
  // Move the module to src/shared, or list it in CLI_MAIN_ENTRY_NAMES and electron-builder.config.cjs.
  expect(lost).toEqual([])
})
