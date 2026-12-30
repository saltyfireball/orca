// BAD-1659: an import declaration below code that uses its binding while the module loads. ES
// modules hoist every import, so the source typechecks and bundles; the CLI's tsc CommonJS output
// keeps imports in source order, so the use runs before the require and throws "Cannot access
// 'x_1' before initialization" (fork main's CLI failed this way on every start). This flags such
// a use: one evaluated at load (not inside a function body) in a top-level statement above the
// import that binds it.
//
//   node config/scripts/fork/late-import-check.mjs [DIR...]   exits 1 naming each late import
import { globSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
// typescript is the native (Go) compiler with no JS AST API; typescript-api is TS 6's.
const ts = require('typescript-api')

export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
/** Source roots the CLI build and the main and preload builds compile. */
export const DEFAULT_DIRS = ['src/cli', 'src/shared', 'src/main', 'src/preload', 'src/packages']

const DEFERRED = new Set([
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ArrowFunction,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.Constructor,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor
])

/** Value bindings an import declaration makes; `import type` and type-only names make none. */
function valueBindings(node) {
  const clause = node.importClause
  if (!clause || clause.isTypeOnly) {
    return []
  }
  const names = []
  if (clause.name) {
    names.push(clause.name.text)
  }
  const bindings = clause.namedBindings
  if (bindings && ts.isNamespaceImport(bindings)) {
    names.push(bindings.name.text)
  } else if (bindings) {
    for (const element of bindings.elements) {
      if (!element.isTypeOnly) {
        names.push(element.name.text)
      }
    }
  }
  return names
}

/** Identifiers a statement reads while the module loads: function bodies and types run later or never. */
function loadTimeIdentifiers(statement, into) {
  const visit = (node) => {
    if (
      DEFERRED.has(node.kind) ||
      ts.isTypeNode(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      // An instance field's initializer runs on `new`, not at load; a static one runs at load.
      (ts.isPropertyDeclaration(node) &&
        !node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword))
    ) {
      return
    }
    if (ts.isIdentifier(node)) {
      into.add(node.text)
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(statement)
}

// Blanks, comments, a directive and whole import statements, from the top of a file.
const LEADING_IMPORTS =
  /(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|(['"])use \w+\1;?|import\s*(?:type\s+)?(?:[\w$*{},\s]+?\sfrom\s*)?(['"])[^'"\n]*\2;?)/y
const IMPORT_WORD = /\bimport\b(?!\s*[(.])/

/** False when no import can follow other code. Parsing all of the source took over 30 s on a busy
 *  machine (BAD-2281), and few files need it; a word in a comment or a string only costs a parse. */
function mayImportLate(text) {
  LEADING_IMPORTS.lastIndex = 0
  let end = 0
  while (LEADING_IMPORTS.test(text)) {
    end = LEADING_IMPORTS.lastIndex
  }
  return IMPORT_WORD.test(text.slice(end))
}

/** Each late import in one file's text: `{ line, name }` for a binding used at load above it. */
export function findLateImports(fileName, text) {
  if (!mayImportLate(text)) {
    return []
  }
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false)
  const usedAbove = new Set()
  const found = []
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      // Vitest's transform hoists vi.mock and vi.hoisted above every import; only tests load these.
      if (statement.moduleSpecifier.text === 'vitest') {
        continue
      }
      for (const name of valueBindings(statement)) {
        if (usedAbove.has(name)) {
          const line = source.getLineAndCharacterOfPosition(statement.getStart(source)).line + 1
          found.push({ line, name })
        }
      }
      continue
    }
    // `export { x } from './y'` reads from the other module and binds no local name here.
    if (ts.isExportDeclaration(statement) && statement.moduleSpecifier) {
      continue
    }
    loadTimeIdentifiers(statement, usedAbove)
  }
  return found
}

/** Every late import under the given source dirs, as `file:line name` strings. */
export function checkLateImports(dirs = DEFAULT_DIRS, root = REPO_ROOT) {
  const files = globSync(
    dirs.map((dir) => `${dir}/**/*.{ts,tsx,mts,cts}`),
    { cwd: root, exclude: ['**/node_modules/**', '**/*.d.ts'] }
  ).sort()
  const problems = []
  for (const file of files) {
    for (const { line, name } of findLateImports(
      file,
      readFileSync(path.join(root, file), 'utf8')
    )) {
      problems.push(`${file.replaceAll('\\', '/')}:${line} ${name}`)
    }
  }
  return problems
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const dirs = process.argv.slice(2)
  const problems = checkLateImports(dirs.length > 0 ? dirs : DEFAULT_DIRS)
  if (problems.length > 0) {
    console.error(
      `Imports below a load-time use of their binding (move each to the import block at the top):\n${problems.join('\n')}`
    )
    process.exit(1)
  }
  console.log('late-import-check: no import below a load-time use of its binding')
}
