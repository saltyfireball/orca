// BAD-2272: finds the codes of the errors a source file makes, for fork-rpc-error-codes.test.ts.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseSync } from 'oxc-parser'

type Node = { type: string; start: number; [key: string]: unknown }
export type ThrownCode = { error: string; code: string; line: number }

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof Reflect.get(value, 'type') === 'string'
const nodes = (value: unknown): Node[] => (Array.isArray(value) ? value.filter(isNode) : [])
const child = (node: Node | null, key: string): Node | null => {
  const value = node?.[key]
  return isNode(value) ? value : null
}

function walk(node: Node, visit: (node: Node) => void): void {
  visit(node)
  for (const value of Object.values(node)) {
    for (const item of isNode(value) ? [value] : nodes(value)) {
      walk(item, visit)
    }
  }
}

const SHARED = join(import.meta.dirname, '../../../shared')
const CODE_SHAPE = /^[a-z0-9]+(?:[_-][a-z0-9]+)+$/

/** The text of a constant (`GONE_CODE`, `CODES.gone`) here or in the file it is imported from. */
function constantText(name: string, file: string, source: string): string | null {
  const [head = '', key] = name.split('.')
  const imported = [...source.matchAll(/import (?:type )?\{([^}]*)\} from '([^']+)'/g)]
    .flatMap(([, names = '', from = '']) => names.split(',').map((entry) => ({ entry, from })))
    .map(({ entry, from }) => ({ names: entry.trim().split(/\s+as\s+/), from }))
    .find(({ names }) => names.at(-1) === head)
  let text = source
  let original = head
  if (imported) {
    const { from } = imported
    const path = `${from.startsWith('#shared/') ? from.replace('#shared', SHARED) : join(dirname(file), from)}.ts`
    text = existsSync(path) ? readFileSync(path, 'utf8') : ''
    original = imported.names[0] ?? head
  }
  const value = text.split(new RegExp(`\\bconst ${original}\\b[^=]*=\\s*`))[1] ?? ''
  const written = key ? value.split(new RegExp(`\\b${key}:\\s*`))[1] : value
  return /^'([^']*)'/.exec(written ?? '')?.[1] ?? null
}

const nameOf = (node: Node | null): string => (typeof node?.name === 'string' ? node.name : '')

function codeField(object: Node | undefined): Node | null {
  const field = nodes(object?.properties).find(
    (property) => nameOf(child(property, 'key')) === 'code'
  )
  return child(field ?? null, 'value')
}

/** Codes given to an error class's first argument, a class's own `code`, or Object.assign on an error. */
export function thrownErrorCodes(file: string, source: string): ThrownCode[] {
  const found: ThrownCode[] = []
  const add = (error: string, node: Node | null): void => {
    if (!node) {
      return
    }
    const text = source.slice(node.start, Number(node.end))
    // A constant that cannot be read keeps its name, so it is reported rather than missed.
    const code = /^[A-Z][A-Z0-9_]*(?:\.\w+)?$/.test(text)
      ? (constantText(text, file, source) ?? text)
      : node.value
    if (typeof code === 'string' && (CODE_SHAPE.test(code) || code === text)) {
      found.push({ error, code, line: source.slice(0, node.start).split('\n').length })
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a parsed program is a node like any other.
  walk(parseSync(file, source).program as unknown as Node, (node) => {
    const [first, ...rest] = nodes(node.arguments)
    const callee = child(node, 'callee')
    if (node.type === 'NewExpression' && /\w(?:Error|Refusal|Refused)$/.test(nameOf(callee))) {
      add(nameOf(callee), first ?? null)
    } else if (node.type === 'CallExpression' && nameOf(child(callee, 'property')) === 'assign') {
      if (first?.type === 'NewExpression') {
        rest.forEach((object) => add('Object.assign', codeField(object)))
      }
    } else if (node.type === 'ClassDeclaration' && child(node, 'superClass')) {
      const field = nodes(child(node, 'body')?.body).find(
        (member) => nameOf(child(member, 'key')) === 'code'
      )
      add(nameOf(child(node, 'id')), child(field ?? null, 'value'))
    }
  })
  return found
}
