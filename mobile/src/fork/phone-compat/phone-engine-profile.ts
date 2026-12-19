// Fork (BAD-1996): the phone's JavaScript engine as a Node test sees it. TestFlight 0.0.78 crashed on
// every launch on Array.prototype.toSorted, which Node has and the phone does not, so every test
// passed. The profile hides what the phone is not known to have from the app's code (its own modules
// and its packages): read there, each is undefined, so `x.toSorted(...)` throws as on the phone and an
// install guard (`typeof Array.prototype.toSorted !== 'function'`) installs its own. The test runner,
// which shares the realm, still gets the built-in. Then the setup runs the app entry's own installs.
import missing from './phone-engine-missing.json'

type Holder = Record<string | symbol, unknown>

/** Code the phone never runs: the test runner, the test renderer, test files and their support, the
 *  desktop's own main, CLI and window code a test may reach, and this harness. */
const RUNNER_FRAME =
  /node:|\(internal\/|\/node_modules\/(vitest|@vitest\/[^/]+|vite|vite-node|chai|tinyspy|tinyrainbow|tinypool|loupe|pretty-format|react-test-renderer|magic-string|es-module-lexer|@jridgewell\/[^/]+|std-env|pathe|expect-type)\/|\/src\/fork\/phone-compat\/|\.(test|test-fixture|test-support)\.[cm]?[jt]sx?:|\/test-support\/|(?<!\/mobile)\/src\/(main|cli|renderer)\//

function callerIsRunner(accessor: (...args: never[]) => unknown): boolean {
  const holder: { stack?: string } = {}
  Error.captureStackTrace(holder, accessor)
  const frame = holder.stack?.split('\n')[1] ?? ''
  return RUNNER_FRAME.test(frame)
}

function iteratorPrototype(): object {
  return Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())) as object
}

function prototypeOf(name: string): object | undefined {
  if (name === 'TypedArray') {
    return Object.getPrototypeOf(Uint8Array.prototype) as object
  }
  if (name === 'Iterator') {
    return iteratorPrototype()
  }
  const ctor = (globalThis as Holder)[name] as { prototype?: object } | undefined
  return ctor?.prototype
}

function hide(target: object | undefined, name: string, label: string, out: string[]): void {
  if (!target || !Object.hasOwn(target, name)) {
    return
  }
  const original = (target as Holder)[name]
  const accessor = function phoneEngineBuiltin(this: unknown): unknown {
    return callerIsRunner(accessor) ? original : undefined
  }
  Object.defineProperty(target, name, {
    configurable: true,
    enumerable: false,
    get: accessor,
    // An install (`proto.x = fn`) replaces the hidden built-in for every caller.
    set(value: unknown) {
      Object.defineProperty(target, name, {
        configurable: true,
        enumerable: false,
        writable: true,
        value
      })
    }
  })
  out.push(label)
}

/** Hides every built-in the phone engine lacks from the app's code; returns what this runtime had. */
export function hidePhoneMissingBuiltins(): string[] {
  const hidden: string[] = []
  for (const [owner, names] of Object.entries(missing.prototypes)) {
    for (const name of names) {
      hide(prototypeOf(owner), name, `${owner}.prototype.${name}`, hidden)
    }
  }
  for (const [owner, names] of Object.entries(missing.statics)) {
    const target = (globalThis as Holder)[owner] as object | undefined
    for (const name of names) {
      hide(target, name, `${owner}.${name}`, hidden)
    }
  }
  for (const name of missing.globals) {
    hide(globalThis, name, name, hidden)
  }
  return hidden
}

/** The app entry's runtime installs (side-effect imports under ./src/fork/runtime/), in its order. */
export function entryRuntimeImports(entrySource: string): string[] {
  return [...entrySource.matchAll(/^import\s+['"](\.\/src\/fork\/runtime\/[^'"]+)['"]/gm)].map(
    (match) => match[1]!
  )
}
