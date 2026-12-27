// BAD-1226: worker retry holds a lost or exited worker only by its exit kind, so every place that
// builds such a stop must name one. A stop with none reads as a crash and is retried, which is how a
// chat worker a person closed came to be restarted. This reads the source for every object literal
// with `reason: 'lost'` or `reason: 'exited'` and fails on one that carries no `exitKind`, so the
// next producer (an upstream merge included) is caught here instead of becoming a retry.
// BAD-1333: the scan reads types, not text. A reason from a variable, a parameter, a shorthand
// `reason` or a conditional counts when its type can be 'lost' or 'exited', and `exitKind` counts
// only as a property of that literal (or a spread that always carries one) whose value is not
// plain undefined, not as a word anywhere in it.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript-api'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..', '..', '..', '..')
const SCANNED = ['src/main', 'src/shared']
const STOP_REASONS = new Set(['lost', 'exited'])

/** Matches that are no worker stop, by file, each with why. */
const NOT_A_WORKER_STOP: Record<string, string> = {}

/** The producers known when this was written; the scan must still find each of them. */
const KNOWN_PRODUCERS = [
  'src/main/runtime/orchestration/workers/turn-stops/chat-worker-provider-death.ts',
  'src/main/runtime/orchestration/workers/turn-stops/worker-background-waits.ts',
  'src/main/runtime/orchestration/workers/lifecycle/worker-exit-settlement.ts',
  'src/main/runtime/terminal/lifecycle/agent-exit-ending.ts',
  'src/main/runtime/orchestration/workers/turn-stops/restart-worker-stop-report.ts',
  'src/main/runtime/orchestration/terminal-authority/runtime-legacy-worker-terminal-recovery-persistence.ts',
  // Its reason is `stop.reason`, typed WorkerTurnStopReason: found only because types are read.
  // worker-turn-stop-report.ts's retry hook, moved out of that upstream file (BAD-1640).
  'src/main/fork/worker-retry/turn-stop-report-hooks.ts'
]

type Producer = { file: string; line: number; reason: string; hasExitKind: boolean }

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? [] : sourceFiles(path)
    }
    return /\.tsx?$/.test(entry.name) &&
      !/\.test(-support)?\.tsx?$|\.test-fixture\.ts$/.test(entry.name)
      ? [path]
      : []
  })
}

function propertyNamed(literal: ts.ObjectLiteralExpression, name: string) {
  return literal.properties.find(
    (property) =>
      (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
      (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
      property.name.text === name
  ) as ts.PropertyAssignment | ts.ShorthandPropertyAssignment | undefined
}

const valueOf = (property: ts.PropertyAssignment | ts.ShorthandPropertyAssignment) =>
  ts.isPropertyAssignment(property) ? property.initializer : property.name

/** The string literal values a type can take that are a lost or exited stop's reason. */
function stopReasonsOf(type: ts.Type): string[] {
  return (type.isUnion() ? type.types : [type]).flatMap((part) =>
    part.isStringLiteral() && STOP_REASONS.has(part.value) ? [part.value] : []
  )
}

const isOnlyUndefined = (type: ts.Type) =>
  (type.isUnion() ? type.types : [type]).every(
    (part) => (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0
  )

/** A literal assigned where no exit kind can go (a daemon or broker reason) is no worker stop. */
function takesExitKind(checker: ts.TypeChecker, literal: ts.ObjectLiteralExpression): boolean {
  const context = checker.getContextualType(literal)
  if (!context) {
    return true
  }
  const parts = context.isUnion() ? context.types : [context]
  return parts.some((part) => checker.getPropertyOfType(part, 'exitKind') !== undefined)
}

function carriesExitKind(checker: ts.TypeChecker, literal: ts.ObjectLiteralExpression): boolean {
  const own = propertyNamed(literal, 'exitKind')
  if (own) {
    return !isOnlyUndefined(checker.getTypeAtLocation(valueOf(own)))
  }
  return literal.properties.some((property) => {
    if (!ts.isSpreadAssignment(property)) {
      return false
    }
    const spread = checker.getTypeAtLocation(property.expression)
    const exitKind = checker.getPropertyOfType(spread, 'exitKind')
    return (
      exitKind !== undefined &&
      (exitKind.flags & ts.SymbolFlags.Optional) === 0 &&
      !isOnlyUndefined(checker.getTypeOfSymbol(exitKind))
    )
  })
}

/** Every object literal in `files` whose `reason` can be a lost or exited stop's. */
export function scanStopProducers(program: ts.Program, files: string[], root: string): Producer[] {
  const checker = program.getTypeChecker()
  const found: Producer[] = []
  for (const path of files) {
    const source = program.getSourceFile(path)
    if (!source) {
      throw new Error(`the scan's program has no ${path}`)
    }
    const file = relative(root, path).split('\\').join('/')
    if (NOT_A_WORKER_STOP[file]) {
      continue
    }
    const visit = (node: ts.Node): void => {
      if (ts.isObjectLiteralExpression(node)) {
        const reason = propertyNamed(node, 'reason')
        const reasons = reason ? stopReasonsOf(checker.getTypeAtLocation(valueOf(reason))) : []
        if (reason && reasons.length > 0 && takesExitKind(checker, node)) {
          found.push({
            file,
            line: source.getLineAndCharacterOfPosition(reason.getStart(source)).line + 1,
            reason: reasons.join("' | '"),
            hasExitKind: carriesExitKind(checker, node)
          })
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return found
}

function compilerOptions(): ts.CompilerOptions {
  const config = ts.getParsedCommandLineOfConfigFile(
    join(ROOT, 'config/tsconfig.node.json'),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
      }
    }
  )
  if (!config) {
    throw new Error('config/tsconfig.node.json did not parse')
  }
  return { ...config.options, noEmit: true, incremental: false, composite: false }
}

function scanRepo(): Producer[] {
  // Only a file that says `reason` can build an object literal with that property.
  const files = SCANNED.flatMap((dir) => sourceFiles(join(ROOT, dir))).filter((path) =>
    /\breason\b/.test(readFileSync(path, 'utf8'))
  )
  const program = ts.createProgram({ rootNames: files, options: compilerOptions() })
  return scanStopProducers(program, files, ROOT)
}

const withoutExitKind = (producers: Producer[]) =>
  producers
    .filter(({ hasExitKind }) => !hasExitKind)
    .map(({ file, line, reason }) => `${file}:${line} reason '${reason}'`)

describe('producers of a lost or exited worker stop', () => {
  // About 8 s: the checker loads every module the scanned files import.
  const producers = scanRepo()

  it('finds every known producer', () => {
    const files = new Set(producers.map(({ file }) => file))
    expect(KNOWN_PRODUCERS.filter((file) => !files.has(file))).toEqual([])
  })

  it('gives each an exit kind, so worker retry can tell a close from a crash', () => {
    expect(withoutExitKind(producers)).toEqual([])
  })
})

describe('the producer scan', () => {
  const FIXTURE_ROOT = '/fixture'
  const FIXTURE = `${FIXTURE_ROOT}/stops.ts`
  const SOURCE = `
type Reason = 'finished' | 'lost' | 'exited'
type Stop = { from?: string; reason: Reason; cause?: string; exitKind?: 'agent_lost' }
type DaemonEnd = { reason: 'exited' | 'killed' }
declare function report(stop: Stop): void
declare function end(value: DaemonEnd): void
declare const goneReason: 'lost' | 'exited'
declare const anyReason: Reason
declare const kind: { exitKind: 'agent_lost' }
declare const maybeKind: { exitKind?: 'agent_lost' }
declare const closed: boolean

const fromVariable: Stop = { reason: goneReason } // line 13
function fromParameter(reason: 'lost' | 'exited') {
  report({ reason, cause: 'gone' }) // line 15
}
report({ reason: closed ? 'lost' : 'exited' }) // line 17
report({ reason: anyReason, exitKind: undefined }) // line 18
report({ ...maybeKind, reason: 'lost' }) // line 19
report({ reason: goneReason, exitKind: 'agent_lost' })
report({ ...kind, reason: anyReason })
report({ reason: 'finished' })
end({ reason: 'exited' })
const untyped = { reason: 'lost' as const, cause: 'exitKind is only a word here' } // line 24
`

  function scanFixture(): Producer[] {
    const options: ts.CompilerOptions = { strict: true, noEmit: true, noLib: true, types: [] }
    const host = ts.createCompilerHost(options)
    const readSource = host.getSourceFile
    host.getSourceFile = (fileName, language, onError) =>
      fileName === FIXTURE
        ? ts.createSourceFile(fileName, SOURCE, language)
        : readSource.call(host, fileName, language, onError)
    host.fileExists = (fileName) => fileName === FIXTURE
    const program = ts.createProgram({ rootNames: [FIXTURE], options, host })
    return scanStopProducers(program, [FIXTURE], FIXTURE_ROOT)
  }

  it('fails a stop whose reason is not a string literal and carries no exit kind', () => {
    expect(withoutExitKind(scanFixture())).toEqual([
      "stops.ts:13 reason 'lost' | 'exited'",
      "stops.ts:15 reason 'lost' | 'exited'",
      "stops.ts:17 reason 'lost' | 'exited'",
      "stops.ts:18 reason 'lost' | 'exited'",
      "stops.ts:19 reason 'lost'",
      "stops.ts:24 reason 'lost'"
    ])
  })

  it('passes a stop with an exit kind, and leaves alone what is no worker stop', () => {
    const passed = scanFixture()
      .filter(({ hasExitKind }) => hasExitKind)
      .map(({ line }) => line)
    expect(passed).toEqual([20, 21])
  })
})
