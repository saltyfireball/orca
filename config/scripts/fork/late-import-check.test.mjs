// BAD-1659: imports below a load-time use of their binding, which tsc's CommonJS output runs too late.
import { describe, expect, it } from 'vitest'
import { checkLateImports, findLateImports } from './late-import-check.mjs'

const lines = (...text) => text.join('\n')

describe('late import check', () => {
  it('flags an import below a top-level call that uses it, as the reviewer gate shape had', () => {
    const text = lines(
      "import { z } from 'zod'",
      'export const Shape = {',
      '  flag: lazyZodSchema(() => z.boolean().optional())',
      '}',
      "import { lazyZodSchema } from '../schema/lazy-zod-schema'"
    )
    expect(findLateImports('shape.ts', text)).toEqual([{ line: 5, name: 'lazyZodSchema' }])
  })

  it('flags a static class field and a namespace or default binding read at load', () => {
    const text = lines(
      'class Holder { static value = helpers.make() }',
      'export const fallback = makeDefault()',
      "import * as helpers from './helpers'",
      "import makeDefault from './make-default'"
    )
    expect(findLateImports('holder.ts', text)).toEqual([
      { line: 3, name: 'helpers' },
      { line: 4, name: 'makeDefault' }
    ])
  })

  it('flags an import below code that itself follows comments, a directive and imports', () => {
    const text = lines(
      '/* import */',
      "'use strict'",
      "import './setup'",
      "import type { Only } from './only'",
      'import {',
      '  one, // a word',
      '  two',
      "} from './numbers'",
      'export const made = make(one, two)',
      "import { make } from './make'"
    )
    expect(findLateImports('leading.ts', text)).toEqual([{ line: 10, name: 'make' }])
  })

  it('passes a late import used only in function bodies, instance fields or types', () => {
    const text = lines(
      'export function run(): Later { return later() }',
      'export const arrow = () => later()',
      'class Box { field = later(); method() { return later() } }',
      'type Alias = Later',
      "import { later, type Later } from './later'"
    )
    expect(findLateImports('deferred.ts', text)).toEqual([])
  })

  it('passes re-exports, type-only imports and vitest mocks above the vitest import', () => {
    const text = lines(
      "export { shared } from './shared'",
      "import { shared } from './shared'",
      'export const mocked = vi.fn()',
      "import { vi } from 'vitest'",
      'export const typed: Only | null = null',
      "import type { Only } from './only'"
    )
    expect(findLateImports('reexport.ts', text)).toEqual([])
  })

  it('finds no late import in the sources the CLI, main and preload builds compile', () => {
    expect(checkLateImports()).toEqual([])
  })
})
