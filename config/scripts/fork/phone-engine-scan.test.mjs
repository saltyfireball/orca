// BAD-1996: the phone bundle scan finds a call to a built-in the phone's engine lacks, as the brand
// helper's `kept.toSorted(...)` that crashed TestFlight 0.0.78, and leaves a call the module guards.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseSync } from 'oxc-parser'
import { describe, expect, it } from 'vitest'
import {
  PROFILE,
  entryInstalledNames,
  scanSourceMap,
  unguardedCalls
} from './phone-engine-scan.mjs'

const MOBILE = join(import.meta.dirname, '..', '..', '..', 'mobile')
const profile = JSON.parse(readFileSync(join(MOBILE, PROFILE), 'utf8'))
const names = (source, installed = new Set(), file = 'a.ts') =>
  unguardedCalls(parseSync, file, source, profile, installed).map((call) => call.name)

describe('phone engine scan', () => {
  it('finds the calls the phone engine would throw on', () => {
    expect(names('const sorted = kept.toSorted((a, b) => b.length - a.length)')).toEqual([
      'toSorted'
    ])
    expect(
      names('const { promise } = Promise.withResolvers()\nconst g = Map.groupBy(xs, f)')
    ).toEqual(['Promise.withResolvers', 'Map.groupBy'])
    expect(names('const half = new Float16Array(4)')).toEqual(['Float16Array'])
    // A nullable receiver is no guard: the method is still called when there is one.
    expect(names('rows?.findLast((row) => row.ok)')).toEqual(['findLast'])
  })

  it('leaves what the entry installs, what the module tests for, and comments', () => {
    expect(names('kept.toSorted()', new Set(['toSorted']))).toEqual([])
    expect(names("if (typeof Map.groupBy === 'function') Map.groupBy(xs, f)")).toEqual([])
    expect(names("'withResolvers' in Promise ? Promise.withResolvers() : null")).toEqual([])
    expect(names("Reflect.get(Error, 'isError') && Error.isError(e)")).toEqual([])
    expect(names('set.isSubsetOf?.(other)')).toEqual([])
    expect(names('const has = !!"".isWellFormed\nhas ? s.toWellFormed() : s')).toEqual([])
    expect(names('s.toWellFormed()')).toEqual(['toWellFormed'])
    expect(names('// TODO: kept.toSorted() once every engine has it\nkept.slice().sort()')).toEqual(
      []
    )
    // An unrelated method of the same short name is not a built-in the profile names.
    expect(names('sodium.toBase64(bytes, 1)')).toEqual([])
  })

  it("names the module and line of each finding in a bundle's source map", () => {
    const map = {
      sources: [
        '../src/shared/fork/brand/fork-brand.ts',
        '/x/node_modules/lib/index.js',
        'logo.png'
      ],
      sourcesContent: ['const a = 1\nreturn kept.toSorted()', 'x.findLastIndex(f)', 'binary']
    }
    expect(scanSourceMap(parseSync, map, profile, new Set())).toEqual([
      '../src/shared/fork/brand/fork-brand.ts:2 toSorted',
      'node_modules/lib/index.js:1 findLastIndex'
    ])
  })

  it("reads what the app entry installs from the entry's first import (BAD-1993)", async () => {
    expect([...(await entryInstalledNames(MOBILE))]).toEqual(
      expect.arrayContaining(['toSorted', 'toReversed', 'toSpliced', 'findLast', 'findLastIndex'])
    )
  })
})
