import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const { collectRuntimeClosure, runtimeImportSpecifiers } = createRequire(import.meta.url)(
  './verify-skills-cli-runtime.cjs'
)

// Deeper than any recursive AST walk survives on Node's default stack.
const CHAIN_LINKS = 50_000

function deepCommaChain(tail) {
  const links = Array.from({ length: CHAIN_LINKS }, (_, index) => `t.k${index}=${index}`)
  return `var t={};${links.join(',')},${tail};\n`
}

describe('verify-skills-cli-runtime', () => {
  let root = null

  afterEach(() => {
    if (root) {
      rmSync(root, { recursive: true, force: true })
      root = null
    }
  })

  it('follows a require at the end of a minified comma chain tens of thousands deep', () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'skills-cli-closure-')))
    const outDir = join(root, 'out')
    mkdirSync(join(outDir, 'cli'), { recursive: true })
    mkdirSync(join(outDir, 'main', 'chunks'), { recursive: true })
    writeFileSync(join(outDir, 'cli', 'index.js'), 'require("../main/chunks/startup.js")\n')
    writeFileSync(
      join(outDir, 'main', 'chunks', 'startup.js'),
      deepCommaChain('require("./after-chain.js")')
    )
    writeFileSync(join(outDir, 'main', 'chunks', 'after-chain.js'), 'module.exports = 1\n')

    expect(collectRuntimeClosure(outDir, root)).toEqual(
      [
        join(outDir, 'cli', 'index.js'),
        join(outDir, 'main', 'chunks', 'after-chain.js'),
        join(outDir, 'main', 'chunks', 'startup.js')
      ].sort()
    )
  })

  it('keeps source order for require, require.resolve and import()', () => {
    const source =
      'require("first");x=require.resolve(`second`);import("third");' +
      'other("not-a-load");require(dynamicName)'
    expect(runtimeImportSpecifiers(source, 'chunk.js')).toEqual(['first', 'second', 'third'])
  })
})
