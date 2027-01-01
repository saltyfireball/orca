// BAD-1392: a recursive delete in fork main-process code goes through the archive-safe fs
// (src/main/filesystem/asar-transparent-fs.ts). Inside Electron node:fs sees a file named *.asar
// as a folder, so a recursive rm from node:fs fails part way through a tree that holds one (build
// output, node_modules, an Orca release) and leaves it half deleted. A file that only ever deletes
// Orca's own folders, which never hold an archive, is listed below with its reason.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import ts from 'typescript-api'
import { describe, expect, it } from 'vitest'

const FORK_MAIN = join(__dirname)
const FS_MODULES = new Set(['fs', 'node:fs', 'fs/promises', 'node:fs/promises', 'original-fs'])
const RM_NAMES = new Set(['rm', 'rmSync'])

/** Files allowed a recursive rm from node:fs, with how many calls and why. */
const ALLOWED: Record<string, { calls: number; reason: string }> = {
  'shared-stock-data.ts': {
    calls: 2,
    reason: "Orca's own snapshots of a profile folder (settings and chats), which hold no archive"
  },
  'turn-checkpoints/turn-checkpoint-service.ts': {
    calls: 2,
    reason: "Orca's own shadow git folders under the profile; git keeps objects, never a named file"
  },
  'state-backup/state-backup-write.ts': {
    calls: 2,
    reason: 'the staging folder of a backup, which leaves out an attachment that is an archive'
  },
  'state-backup/state-backup-service.ts': {
    calls: 1,
    reason: 'the same staging folder, when a crash left one'
  },
  'state-backup/state-backup-restore.ts': {
    calls: 2,
    reason: 'the unpacked backup and bot text files, in the orca CLI with no archive in them'
  },
  'worktree-move/worktree-move-host.ts': {
    calls: 1,
    reason: 'a scratch folder from mkdtemp that holds a patch and a git index'
  }
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      return sourceFiles(path)
    }
    const isSource = /\.(ts|tsx|mts|cts)$/.test(entry.name) && !entry.name.endsWith('.d.ts')
    const isTest = /\.test\.|test-fixture|test-kit|\.test-/.test(entry.name)
    return isSource && !isTest ? [path] : []
  })
}

function isRecursive(options: ts.Expression | undefined): boolean {
  if (!options) {
    return false
  }
  if (!ts.isObjectLiteralExpression(options)) {
    // Options built elsewhere: cannot tell, so count it.
    return true
  }
  return options.properties.some((property) => {
    if (ts.isShorthandPropertyAssignment(property)) {
      return property.name.text === 'recursive'
    }
    if (!ts.isPropertyAssignment(property) || property.name.getText() !== 'recursive') {
      return false
    }
    return property.initializer.kind !== ts.SyntaxKind.FalseKeyword
  })
}

/** Lines of recursive rm/rmSync calls that reach node:fs directly. */
function recursiveNodeFsDeletes(text: string, fileName = 'file.ts'): number[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true)
  const named = new Set<string>()
  const namespaces = new Set<string>()
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      continue
    }
    if (!FS_MODULES.has(statement.moduleSpecifier.text)) {
      continue
    }
    const clause = statement.importClause
    if (clause?.name) {
      namespaces.add(clause.name.text)
    }
    const bindings = clause?.namedBindings
    if (bindings && ts.isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text)
    } else if (bindings) {
      for (const element of bindings.elements) {
        const imported = (element.propertyName ?? element.name).text
        if (RM_NAMES.has(imported)) {
          named.add(element.name.text)
        } else if (imported === 'promises') {
          namespaces.add(element.name.text)
        }
      }
    }
  }
  const rootName = (expression: ts.Expression): string | null => {
    while (ts.isPropertyAccessExpression(expression)) {
      expression = expression.expression
    }
    return ts.isIdentifier(expression) ? expression.text : null
  }
  const lines: number[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const direct = ts.isIdentifier(callee) && named.has(callee.text)
      const viaNamespace =
        ts.isPropertyAccessExpression(callee) &&
        RM_NAMES.has(callee.name.text) &&
        namespaces.has(rootName(callee.expression) ?? '')
      if ((direct || viaNamespace) && isRecursive(node.arguments[1])) {
        lines.push(source.getLineAndCharacterOfPosition(node.getStart()).line + 1)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return lines
}

describe('fork recursive deletes', () => {
  it('finds recursive node:fs deletes in every import form', () => {
    expect(
      recursiveNodeFsDeletes(
        [
          "import { rm as remove, rmSync } from 'node:fs/promises'",
          "import * as fs from 'node:fs'",
          "import { promises as fsp } from 'fs'",
          'remove(a, { recursive: true })',
          'rmSync(a, { force: true })',
          'fs.promises.rm(a, { recursive: true, force: true })',
          'fs.rmSync(a, options)',
          'fsp.rm(a, { recursive: false })',
          'fsp.rm(a, { recursive })'
        ].join('\n')
      )
    ).toEqual([4, 6, 7, 9])
  })

  it('passes a delete through the archive-safe fs', () => {
    expect(
      recursiveNodeFsDeletes(
        [
          "import { rm } from '../../filesystem/asar-transparent-fs'",
          'rm(a, { recursive: true, force: true })'
        ].join('\n')
      )
    ).toEqual([])
  })

  it('reaches node:fs recursively only from the files listed with a reason', () => {
    const found: Record<string, number[]> = {}
    for (const path of sourceFiles(FORK_MAIN)) {
      const lines = recursiveNodeFsDeletes(readFileSync(path, 'utf8'), path)
      if (lines.length > 0) {
        found[relative(FORK_MAIN, path).split(sep).join('/')] = lines
      }
    }
    const unlisted = Object.entries(found)
      .filter(([file, lines]) => ALLOWED[file]?.calls !== lines.length)
      .map(([file, lines]) => `${file}:${lines.join(',')}`)
    // A file here deletes a tree with node:fs: import rm from src/main/filesystem/asar-transparent-fs,
    // or list it in ALLOWED with the reason its folders never hold an .asar file.
    expect(unlisted).toEqual([])
    const stale = Object.keys(ALLOWED).filter((file) => !found[file])
    expect(stale).toEqual([])
  })
})
