#!/usr/bin/env node
// BAD-1996: the phone bundle's calls to built-ins the phone's JavaScript engine lacks. TestFlight 0.0.78
// crashed on every launch on Array.prototype.toSorted: Node, which runs every test, has it. This reads
// the iOS export's source map (every module in the Hermes bundle, as written) with oxc's parser and
// fails on a call to a built-in in mobile/src/fork/phone-compat/phone-engine-missing.json
// (`scanMethods` by name, `statics` as Owner.name, `globals` by name) that the app entry does not
// install, unless the same module tests for it first (typeof x.name, 'name' in x, Reflect.get, an
// optional call, or any read of it that is not a call).
//
//   node config/scripts/fork/phone-engine-scan.mjs BUNDLE.map [--mobile mobile]
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
export const PROFILE = 'src/fork/phone-compat/phone-engine-missing.json'
export const ARRAY_POLYFILL = 'src/fork/runtime/array-copy-methods-polyfill.ts'
export const ARRAY_INSTALL = './src/fork/runtime/install-array-copy-methods'

/** What the app entry installs before anything else runs: nothing unless its first import is the installer. */
export async function entryInstalledNames(mobileDir) {
  const entry = readFileSync(path.join(mobileDir, 'index.js'), 'utf8')
  const first = entry.match(/^import\s+['"]([^'"]+)['"]/m)?.[1]
  const polyfill = path.join(mobileDir, ARRAY_POLYFILL)
  if (first !== ARRAY_INSTALL || !existsSync(polyfill)) {
    return new Set()
  }
  const { installArrayCopyMethods } = await import(pathToFileURL(polyfill).href)
  return new Set(installArrayCopyMethods({}))
}

function lang(file) {
  const ext = path.extname(file).toLowerCase()
  return ext === '.ts' || ext === '.mts' || ext === '.cts'
    ? 'ts'
    : ext === '.tsx'
      ? 'tsx'
      : ext === '.jsx'
        ? 'jsx'
        : 'js'
}

const WELL_FORMED = ['isWellFormed', 'toWellFormed']

const memberName = (node) =>
  node?.type === 'MemberExpression' && !node.computed && node.property?.type === 'Identifier'
    ? node.property.name
    : null

/**
 * Calls in one module's source to built-ins the profile names and the entry does not install, each
 * `{ name, line }`; a name the module also tests for is left out. `parse` is oxc-parser's parseSync.
 */
export function unguardedCalls(parse, file, source, profile, installed) {
  const methods = new Set(profile.scanMethods.filter((name) => !installed.has(name)))
  const statics = new Map(
    Object.entries(profile.statics).map(([owner, names]) => [owner, new Set(names)])
  )
  const globals = new Set(profile.globals)
  const { program } = parse(file, source, { lang: lang(file) })
  const lineStarts = [0]
  for (let i = source.indexOf('\n'); i !== -1; i = source.indexOf('\n', i + 1)) {
    lineStarts.push(i + 1)
  }
  const line = (offset) => {
    let low = 0
    let high = lineStarts.length - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if (lineStarts[mid] <= offset) {
        low = mid
      } else {
        high = mid - 1
      }
    }
    return low + 1
  }
  const builtinOf = (member) => {
    const name = memberName(member)
    if (!name) {
      return null
    }
    const owner = member.object?.type === 'Identifier' ? member.object.name : null
    if (owner && statics.get(owner)?.has(name)) {
      return `${owner}.${name}`
    }
    return methods.has(name) ? name : null
  }
  const calls = []
  const guarded = new Set()
  const visit = (node, parent) => {
    if (node.type === 'CallExpression' || node.type === 'NewExpression') {
      const name = builtinOf(node.callee)
      if (name) {
        if (node.optional) {
          guarded.add(name)
        } else {
          calls.push({ name, line: line(node.start) })
        }
      } else if (node.callee?.type === 'Identifier' && globals.has(node.callee.name)) {
        calls.push({ name: node.callee.name, line: line(node.start) })
      }
      if (
        node.callee?.type === 'MemberExpression' &&
        node.callee.object?.type === 'Identifier' &&
        node.callee.object.name === 'Reflect'
      ) {
        for (const arg of node.arguments) {
          if (arg.type === 'Literal' && typeof arg.value === 'string') {
            guarded.add(arg.value)
          }
        }
      }
    } else if (node.type === 'MemberExpression') {
      const isCallee =
        (parent?.type === 'CallExpression' || parent?.type === 'NewExpression') &&
        parent.callee === node
      const name = isCallee ? null : builtinOf(node)
      if (name) {
        guarded.add(name)
      }
    } else if (
      node.type === 'BinaryExpression' &&
      node.operator === 'in' &&
      node.left?.type === 'Literal' &&
      typeof node.left.value === 'string'
    ) {
      guarded.add(node.left.value)
    } else if (
      node.type === 'UnaryExpression' &&
      node.operator === 'typeof' &&
      node.argument?.type === 'Identifier' &&
      globals.has(node.argument.name)
    ) {
      guarded.add(node.argument.name)
    }
    for (const key in node) {
      if (key === 'parent') {
        continue
      }
      const value = node[key]
      if (Array.isArray(value)) {
        for (const child of value) {
          if (child && typeof child.type === 'string') {
            visit(child, node)
          }
        }
      } else if (value && typeof value === 'object' && typeof value.type === 'string') {
        visit(value, node)
      }
    }
  }
  visit(program, null)
  // Every engine has both of these or neither, so a test for one guards the other (smol-toml).
  if (WELL_FORMED.some((name) => guarded.has(name))) {
    WELL_FORMED.forEach((name) => guarded.add(name))
  }
  return calls.filter((call) => !guarded.has(call.name) && !guarded.has(call.name.split('.').pop()))
}

/** Every unguarded call in the bundle's modules, as `source:line name`. */
export function scanSourceMap(parse, map, profile, installed) {
  const findings = []
  const sources = map.sources ?? []
  sources.forEach((file, index) => {
    const source = map.sourcesContent?.[index]
    if (typeof source !== 'string' || !/\.(m|c)?[jt]sx?$/.test(file)) {
      return
    }
    for (const call of unguardedCalls(parse, file, source, profile, installed)) {
      findings.push(
        `${file.replace(/^.*node_modules\//, 'node_modules/')}:${call.line} ${call.name}`
      )
    }
  })
  return findings
}

async function main(argv) {
  const mapFile = argv.find((arg) => !arg.startsWith('--'))
  const mobileIndex = argv.indexOf('--mobile')
  const mobileDir = path.resolve(
    mobileIndex === -1 ? path.join(REPO_ROOT, 'mobile') : argv[mobileIndex + 1]
  )
  if (!mapFile) {
    throw new Error('Usage: phone-engine-scan.mjs BUNDLE.map [--mobile DIR]')
  }
  const { parseSync } = createRequire(path.join(REPO_ROOT, 'package.json'))('oxc-parser')
  // This script's own profile, so an older commit's bundle is held to today's list.
  const profile = JSON.parse(readFileSync(path.join(REPO_ROOT, 'mobile', PROFILE), 'utf8'))
  const installed = await entryInstalledNames(mobileDir)
  const map = JSON.parse(readFileSync(mapFile, 'utf8'))
  if (!Array.isArray(map.sourcesContent)) {
    throw new Error(`${mapFile} has no sourcesContent: export with --source-maps`)
  }
  const findings = scanSourceMap(parseSync, map, profile, installed)
  console.log(
    `phone engine scan: ${map.sources.length} modules, the entry installs ${[...installed].join(', ') || 'nothing'}`
  )
  for (const finding of findings) {
    console.error(`::error::the phone engine lacks ${finding.split(' ').pop()}: ${finding}`)
  }
  console.log(`phone engine scan: ${findings.length} call(s) to built-ins the phone lacks`)
  return findings.length === 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  main(process.argv.slice(2)).then(
    (ok) => {
      process.exitCode = ok ? 0 : 1
    },
    (error) => {
      console.error(`[phone-engine-scan] ${error instanceof Error ? error.message : String(error)}`)
      process.exitCode = 1
    }
  )
}
