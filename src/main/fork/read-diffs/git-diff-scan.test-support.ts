// BAD-2212 (FORK.md): finds every `git diff` in a source file, for read-diffs.test.ts.
import { parseSync } from 'oxc-parser'

type Node = { type: string; start: number; [key: string]: unknown }

export type SourceGit = {
  /** Argument lists of a git diff; a value the file does not spell out is null. */
  diffs: { line: number; args: (string | null)[] }[]
  /** Shell text that runs git diff. */
  shell: { line: number; text: string }[]
  /** Starts of a program named git with no runner in between. */
  starts: number[]
}

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof Reflect.get(value, 'type') === 'string'
const nodes = (value: unknown): Node[] => (Array.isArray(value) ? value.filter(isNode) : [])
const child = (node: Node, key: string): Node | null => {
  const value = node[key]
  return isNode(value) ? value : null
}

function walk(node: Node, visit: (node: Node) => void): void {
  visit(node)
  for (const value of Object.values(node)) {
    if (isNode(value)) {
      walk(value, visit)
    } else {
      nodes(value).forEach((item) => walk(item, visit))
    }
  }
}

function bare(node: Node | null): Node | null {
  return node && /^TS(As|Satisfies|NonNull)/.test(node.type)
    ? bare(child(node, 'expression'))
    : node
}

function text(node: Node | null): string | null {
  const value = bare(node)
  if (value?.type === 'Literal') {
    return typeof value.value === 'string' ? value.value : null
  }
  if (value?.type !== 'TemplateLiteral') {
    return null
  }
  return nodes(value.quasis)
    .map((quasi) => String(Reflect.get(Object(quasi.value), 'cooked')))
    .join('${}')
}

const SHELL_DIFF =
  /(?:^|[;&|({\n"'`]|\$\{\})\s*git(?:\s+-\S+(?:\s+[^\s-][^\s;&|]*)?)*?\s+diff\b[^;&|\n]*/g
const PROGRAM_KEYS = new Set(['program', 'file', 'binary', 'command', 'cmd'])
const GROWS_A_LIST = new Set(['push', 'unshift', 'concat'])
const OPTIONS_WITH_VALUE = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace'])

export function gitInSource(file: string, source: string): SourceGit {
  const { program } = parseSync(file, source, { lang: file.endsWith('x') ? 'tsx' : 'ts' })
  const line = (node: Node) => source.slice(0, node.start).split('\n').length
  const found: SourceGit = { diffs: [], shell: [], starts: [] }
  const root: unknown = program
  if (!isNode(root)) {
    throw new Error(`cannot read ${file}`)
  }

  const lists = new Map<string, Node>()
  walk(root, (node) => {
    const init = node.type === 'VariableDeclarator' ? bare(child(node, 'init')) : null
    const name = child(node, 'id')?.name
    if (init?.type === 'ArrayExpression' && typeof name === 'string') {
      lists.set(name, init)
    }
  })
  const values = (elements: unknown): (string | null)[] =>
    nodes(elements).flatMap((element) => {
      if (element.type !== 'SpreadElement') {
        return [text(element)]
      }
      const name = bare(child(element, 'argument'))?.name
      const list = typeof name === 'string' ? lists.get(name) : undefined
      return list ? values(list.elements) : [null]
    })

  const noteList = (node: Node, elements: unknown) => {
    const args = values(elements)
    const at = args.indexOf('diff')
    const before = args.slice(0, at)
    const options = before.every(
      (arg, index) =>
        arg === null || arg.startsWith('-') || OPTIONS_WITH_VALUE.has(before[index - 1] ?? '')
    )
    const next = args[at + 1]
    // `['diff', 'edit']` is a list of words; git's next argument is an option or a computed value.
    if (at !== -1 && options && (next === null || next?.startsWith('-') || (!next && at > 0))) {
      found.diffs.push({ line: line(node), args })
    }
  }

  walk(root, (node) => {
    const written = node.type === 'Literal' || node.type === 'TemplateLiteral' ? text(node) : null
    for (const [command] of written?.matchAll(SHELL_DIFF) ?? []) {
      found.shell.push({ line: line(node), text: command })
    }
    if (node.type === 'ArrayExpression') {
      noteList(node, node.elements)
    }
    if (node.type === 'Property') {
      const key = child(node, 'key')?.name
      if (
        typeof key === 'string' &&
        PROGRAM_KEYS.has(key) &&
        text(child(node, 'value')) === 'git'
      ) {
        found.starts.push(line(node))
      }
    }
    if (node.type === 'CallExpression') {
      const args = nodes(node.arguments)
      const called = child(node, 'callee')
      const method = called && child(called, 'property')?.name
      if (typeof method === 'string' && GROWS_A_LIST.has(method)) {
        noteList(node, args)
      }
      const at = args.findIndex((arg) => text(arg) === 'git')
      const next = at === -1 ? null : bare(args[at + 1] ?? null)
      const name = next?.name
      if (
        next?.type === 'ArrayExpression' ||
        (typeof name === 'string' && /args|argv/i.test(name))
      ) {
        found.starts.push(line(node))
      }
    }
  })
  return found
}
