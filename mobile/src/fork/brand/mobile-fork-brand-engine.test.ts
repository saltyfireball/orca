// BAD-1993: TestFlight 0.0.78 crashed every launch on its agent list. The phone's JavaScript engine has
// no Array.prototype.toSorted, and the brand step called it for any translated string with a value
// naming Orca, like an agent row's "Actions for {{title}}". Runs the real mobile translate wiring's
// brand step on an engine without the ES2023 copying methods.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mobileForkBrandTranslation } from './mobile-fork-brand'
import { setForkBrandEnabled } from '../../../../src/shared/fork/brand/fork-brand'
import { forkBrandTranslation } from '../../../../src/shared/fork/brand/fork-brand-i18n'

const COPY_METHODS = ['toSorted', 'toReversed', 'toSpliced', 'with'] as const
const saved = new Map<string, PropertyDescriptor | undefined>()

function withoutCopyMethods(): void {
  for (const name of COPY_METHODS) {
    saved.set(name, Object.getOwnPropertyDescriptor(Array.prototype, name))
    delete (Array.prototype as unknown as Record<string, unknown>)[name]
  }
}

function restoreCopyMethods(): void {
  for (const [name, descriptor] of saved) {
    if (descriptor) {
      Object.defineProperty(Array.prototype, name, descriptor)
    }
  }
  saved.clear()
}

describe('the phone brand step on an engine without toSorted (BAD-1993)', () => {
  beforeEach(() => {
    setForkBrandEnabled(true)
    withoutCopyMethods()
  })
  afterEach(() => {
    restoreCopyMethods()
    setForkBrandEnabled(false)
  })

  it("brands an agent row's label whose title names Orca, and keeps the title as written", () => {
    expect(typeof (Array.prototype as unknown as { toSorted?: unknown }).toSorted).toBe('undefined')
    const title = 'Tidy the Orca notes folder'
    expect(
      mobileForkBrandTranslation(`Actions for ${title}`, 'agents.list.actions', { title }, true)
    ).toBe(`Actions for ${title}`)
    expect(
      mobileForkBrandTranslation(
        `Open Orca to read ${title} and Orca Box`,
        'k',
        { title, desktop: 'Orca Box' },
        true
      )
    ).toBe(`Open Blackfish to read ${title} and Orca Box`)
  })

  it('gives the text back instead of throwing on values it cannot read', () => {
    const throwing = Object.defineProperty({}, 'title', {
      enumerable: true,
      get() {
        throw new Error('unreadable')
      }
    })
    expect(forkBrandTranslation('Quit Orca', 'k', throwing)).toBe('Quit Orca')
    expect(forkBrandTranslation(undefined as unknown as string, 'k', { title: 'Orca' })).toBe(
      undefined
    )
    expect(forkBrandTranslation('Quit Orca', undefined as unknown as string)).toBe('Quit Blackfish')
  })
})
