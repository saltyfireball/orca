import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  collectLocalizationKeyReferences,
  collectSourceFiles
} from '../localization/catalog-validation/verify-localization-catalog.mjs'
import { collectRuntimeRequiredKeys } from '../localization/catalog-validation/generate-runtime-required-english-catalog.mjs'
import {
  FORK_LOCALIZED_IGNORE_GLOBS,
  FORK_LOCALIZED_SOURCE_DIRS,
  UPSTREAM_KEYS_REPLACED_BY_FORK,
  UPSTREAM_SOURCES_IN_FORK_DIRS,
  isForkLocalizationKey,
  isForkLocalizedSource
} from './fork-localization.mjs'

const repoRoot = resolve(import.meta.dirname, '../../..')
const SOURCE_RE = /\.(?:ts|tsx|js|jsx|mts|cts)$/
const TEST_RE = /\.(?:test|spec)\./

/** Upstream's catalog for the surface a fork folder belongs to. */
function catalogFor(dir) {
  return dir.startsWith('mobile/')
    ? 'mobile/src/i18n/locales/en.json'
    : 'src/renderer/src/i18n/locales/en.json'
}

function flatten(value, prefix = '', keys = new Set()) {
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (child && typeof child === 'object') {
      flatten(child, path, keys)
    } else {
      keys.add(path)
    }
  }
  return keys
}

function forkSourceFiles(dir) {
  return readdirSync(join(repoRoot, dir), { recursive: true })
    .map((entry) => String(entry))
    .filter((entry) => SOURCE_RE.test(entry) && !TEST_RE.test(entry))
    .filter((entry) => isForkLocalizedSource(`${dir}/${entry}`))
    .map((entry) => join(repoRoot, dir, entry))
}

describe('fork localization', () => {
  it('matches only paths inside the fork folders', () => {
    expect(isForkLocalizedSource('mobile/src/components/fork/MobileMarkdownRunSheet.tsx')).toBe(
      true
    )
    expect(isForkLocalizedSource('src/main/fork/app.ts')).toBe(true)
    expect(isForkLocalizedSource('src/main/forked/app.ts')).toBe(false)
    expect(isForkLocalizedSource('src/renderer/src/components/fork/x.tsx')).toBe(false)
  })

  it("keeps upstream's catalog verifiers off the fork folders, but on upstream's files there", async () => {
    for (const dir of FORK_LOCALIZED_SOURCE_DIRS) {
      const kept = (await collectSourceFiles(repoRoot, join(repoRoot, dir))).map((file) =>
        relative(repoRoot, file).split('\\').join('/')
      )
      // readdir order is the file system's: sorted on APFS, hashed on the Linux runner's ext4.
      expect(kept.sort()).toEqual(
        UPSTREAM_SOURCES_IN_FORK_DIRS.filter((file) => file.startsWith(`${dir}/`)).sort()
      )
    }
  })

  it('lets i18next extract upstream files in native-chat/fork and skip the fork ones', () => {
    const dir = 'src/renderer/src/components/native-chat/fork'
    const ignored = FORK_LOCALIZED_IGNORE_GLOBS.filter((glob) => glob.startsWith(`${dir}/`))
    const names = readdirSync(join(repoRoot, dir)).filter(
      (name) => SOURCE_RE.test(name) && !TEST_RE.test(name)
    )
    const matches = (name) =>
      ignored.some((glob) => name.startsWith(glob.slice(dir.length + 1).replace(/\*$/, '')))
    for (const name of names) {
      expect(matches(name), name).toBe(isForkLocalizedSource(`${dir}/${name}`))
    }
  })

  for (const dir of FORK_LOCALIZED_SOURCE_DIRS) {
    it(`gives every ${dir} string one inline English default and no upstream catalog entry`, () => {
      const upstreamKeys = flatten(
        JSON.parse(readFileSync(join(repoRoot, catalogFor(dir)), 'utf8'))
      )
      const fallbacks = new Map()
      for (const file of forkSourceFiles(dir)) {
        const source = readFileSync(file, 'utf8')
        for (const reference of collectLocalizationKeyReferences(file, source, repoRoot)) {
          const where = `${relative(repoRoot, file)}: ${reference.key}`
          // The inline default is what renders, so a fork string must carry one.
          expect(typeof reference.fallback, where).toBe('string')
          expect(upstreamKeys.has(reference.key), `${where} is in ${catalogFor(dir)}`).toBe(false)
          const previous = fallbacks.get(reference.key)
          expect(previous ?? reference.fallback, where).toBe(reference.fallback)
          fallbacks.set(reference.key, reference.fallback)
        }
      }
    })
  }

  // The verifiers skip `fork.` keys, so only this keeps one out of a catalog, where it would
  // replace the inline English in that language (or, in English, in the shipped runtime catalog).
  it('keeps every fork. key out of every catalog', () => {
    const catalogs = ['src/renderer/src/i18n', 'mobile/src/i18n'].flatMap((dir) => [
      `${dir}/en-runtime-required.json`,
      ...readdirSync(join(repoRoot, dir, 'locales')).map((name) => `${dir}/locales/${name}`)
    ])
    for (const catalog of catalogs) {
      const keys = [...flatten(JSON.parse(readFileSync(join(repoRoot, catalog), 'utf8')))]
      expect(keys.filter(isForkLocalizationKey), catalog).toEqual([])
    }
  })

  it('lists only upstream keys the desktop or the phone catalog still has', () => {
    const catalogs = ['src/renderer/src/i18n/locales/en.json', 'mobile/src/i18n/locales/en.json']
    const upstreamKeys = catalogs.map((catalog) =>
      flatten(JSON.parse(readFileSync(join(repoRoot, catalog), 'utf8')))
    )
    for (const key of UPSTREAM_KEYS_REPLACED_BY_FORK) {
      expect(
        upstreamKeys.some((keys) => keys.has(key)),
        key
      ).toBe(true)
    }
  })

  it('keeps a fork-replaced upstream key out of the runtime-required catalog', () => {
    const entries = new Map(UPSTREAM_KEYS_REPLACED_BY_FORK.map((key) => [key, 'English']))
    entries.set('some.other.key', 'English')
    expect([...collectRuntimeRequiredKeys(entries, [])]).toEqual(['some.other.key'])
  })

  it('still finds the Run button strings', () => {
    const files = forkSourceFiles('mobile/src/components/fork')
    const keys = files.flatMap((file) =>
      collectLocalizationKeyReferences(file, readFileSync(file, 'utf8'), repoRoot).map(
        (reference) => reference.key
      )
    )
    expect(keys).toContain('components.markdownBlocks.runCode.action')
  })
})
