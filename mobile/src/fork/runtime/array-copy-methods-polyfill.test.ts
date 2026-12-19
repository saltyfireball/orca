// BAD-1993: the copying array methods the app entry installs on an engine without them behave as the
// built-ins do, and an engine that has them keeps its own.
import { describe, expect, it } from 'vitest'
import { installArrayCopyMethods } from './array-copy-methods-polyfill'

type Copying = {
  toSorted: (compare?: (a: number, b: number) => number) => number[]
  toReversed: () => number[]
  toSpliced: (start: number, deleteCount?: number, ...items: number[]) => number[]
  with: (index: number, value: number) => number[]
  findLast: (test: (value: number) => boolean) => number | undefined
  findLastIndex: (test: (value: number) => boolean) => number
}

/** An array whose prototype chain is a bare copy of Array.prototype without the ES2023 methods. */
function bareArray(values: number[]): { array: number[] & Copying; proto: object } {
  const proto = Object.create(Array.prototype) as Record<string, unknown>
  for (const name of ['toSorted', 'toReversed', 'toSpliced', 'with', 'findLast', 'findLastIndex']) {
    proto[name] = undefined
  }
  const array = Object.setPrototypeOf([...values], proto) as number[] & Copying
  return { array, proto }
}

describe('ES2023 copying array methods (BAD-1993)', () => {
  it('installs each missing method, and each returns a copy as the built-in does', () => {
    const { array, proto } = bareArray([3, 1, 2])
    expect(installArrayCopyMethods(proto)).toEqual([
      'toSorted',
      'toReversed',
      'toSpliced',
      'with',
      'findLast',
      'findLastIndex'
    ])
    expect(array.toSorted()).toEqual([1, 2, 3])
    expect(array.toSorted((a, b) => b - a)).toEqual([3, 2, 1])
    expect(array.toReversed()).toEqual([2, 1, 3])
    expect(array.toSpliced(1, 1, 9, 8)).toEqual([3, 9, 8, 2])
    expect(array.with(-1, 7)).toEqual([3, 1, 7])
    expect(() => array.with(3, 7)).toThrow(RangeError)
    expect(array.findLast((value) => value > 1)).toBe(2)
    expect(array.findLastIndex((value) => value > 5)).toBe(-1)
    expect([...array]).toEqual([3, 1, 2])
    expect(Object.hasOwn(proto, 'toSorted')).toBe(true)
    expect(Object.getOwnPropertyDescriptor(proto, 'toSorted')?.enumerable).toBe(false)
  })

  it("keeps an engine's own methods", () => {
    expect(installArrayCopyMethods()).toEqual([])
    expect(Array.prototype.toSorted.toString()).toContain('[native code]')
  })
})
