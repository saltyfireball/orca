// Fork (BAD-1993): the ES2023 copying array methods, for a phone JavaScript engine without them.
// TestFlight 0.0.78 crashed every launch on `toSorted` in the brand helper, as soon as an agent's title
// named Orca. Shared and upstream code call these methods, so the app's entry installs them when the
// engine lacks them; an engine that has them keeps its own.
type CopyMethods = {
  toSorted?: unknown
  toReversed?: unknown
  toSpliced?: unknown
  with?: unknown
  findLast?: unknown
  findLastIndex?: unknown
}

function define(target: object, name: string, value: (...args: never[]) => unknown): void {
  Object.defineProperty(target, name, {
    value,
    writable: true,
    configurable: true,
    enumerable: false
  })
}

function relativeIndex(index: number, length: number): number {
  const integer = Math.trunc(Number(index)) || 0
  return integer < 0 ? length + integer : integer
}

/** Installs each missing method on `proto` (Array.prototype unless a test passes its own). */
export function installArrayCopyMethods(proto: object = Array.prototype): string[] {
  const methods = proto as CopyMethods
  const installed: string[] = []
  if (typeof methods.toSorted !== 'function') {
    define(
      proto,
      'toSorted',
      function toSorted(this: unknown[], compare?: (a: never, b: never) => number) {
        return Array.prototype.slice.call(this).sort(compare as never)
      }
    )
    installed.push('toSorted')
  }
  if (typeof methods.toReversed !== 'function') {
    define(proto, 'toReversed', function toReversed(this: unknown[]) {
      // oxlint-disable-next-line unicorn/no-array-reverse -- this is toReversed: it reverses its own copy.
      return Array.prototype.slice.call(this).reverse()
    })
    installed.push('toReversed')
  }
  if (typeof methods.toSpliced !== 'function') {
    define(proto, 'toSpliced', function toSpliced(this: unknown[], ...args: never[]) {
      const copy = Array.prototype.slice.call(this)
      Array.prototype.splice.apply(copy, args as never)
      return copy
    })
    installed.push('toSpliced')
  }
  if (typeof methods.with !== 'function') {
    define(proto, 'with', function withAt(this: unknown[], index: number, value: never) {
      const copy = Array.prototype.slice.call(this)
      const at = relativeIndex(index, copy.length)
      if (at < 0 || at >= copy.length) {
        throw new RangeError('Invalid index')
      }
      copy[at] = value
      return copy
    })
    installed.push('with')
  }
  if (typeof methods.findLast !== 'function') {
    define(
      proto,
      'findLast',
      function findLast(
        this: unknown[],
        test: (v: never, i: number, a: unknown[]) => unknown,
        thisArg?: unknown
      ) {
        for (let index = this.length - 1; index >= 0; index -= 1) {
          if (test.call(thisArg, this[index] as never, index, this)) {
            return this[index]
          }
        }
        return undefined
      }
    )
    installed.push('findLast')
  }
  if (typeof methods.findLastIndex !== 'function') {
    define(
      proto,
      'findLastIndex',
      function findLastIndex(
        this: unknown[],
        test: (v: never, i: number, a: unknown[]) => unknown,
        thisArg?: unknown
      ) {
        for (let index = this.length - 1; index >= 0; index -= 1) {
          if (test.call(thisArg, this[index] as never, index, this)) {
            return index
          }
        }
        return -1
      }
    )
    installed.push('findLastIndex')
  }
  return installed
}
