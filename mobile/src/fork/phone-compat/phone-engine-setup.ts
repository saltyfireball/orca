// Fork (BAD-1996): vitest setup for the phone engine profile (vitest.phone-compat.config.ts).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { entryRuntimeImports, hidePhoneMissingBuiltins } from './phone-engine-profile'

const mobileRoot = resolve(import.meta.dirname, '../../..')
// The phone bundle defines it; a release build's value.
Object.assign(globalThis, { __DEV__: false })
hidePhoneMissingBuiltins()
for (const specifier of entryRuntimeImports(
  readFileSync(resolve(mobileRoot, 'index.js'), 'utf8')
)) {
  await import(/* @vite-ignore */ resolve(mobileRoot, specifier))
}
