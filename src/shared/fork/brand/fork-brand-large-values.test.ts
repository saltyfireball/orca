// BAD-1993: a value interpolated into translated text can be any size. A pasted 60 KB phone log in a
// chat made the brand step build a RegExp from it, which threw "Invalid regular expression" inside
// the chat's render and the desktop would not load chats. Runs the desktop's real i18n instance.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { forkBrandText, forkBrandTextKeeping, setForkBrandEnabled } from './fork-brand'
import { forkBrandTranslation } from './fork-brand-i18n'
import { createOrcaI18n } from '../../i18n/orca-i18n-instance'

/** About 100 KB of one pasted phone log naming Orca, with RegExp special characters in every line. */
function pastedLog(name: string): string {
  return Array.from(
    { length: 1_100 },
    (_, i) =>
      `Orca Mobile connection diagnostics ${name}-${i} (a.b*c+d?e^f$g{h}i|j[k]l\\m) App: Orca 0.0.78 rtt=${i % 50}ms\n`
  ).join('')
}

const NativeRegExp = globalThis.RegExp

/**
 * V8 (Electron, Node) refuses a pattern this large with "Invalid regular expression"; Bun, which runs
 * these tests, compiles it. The stand-in refuses the same way, so the test sees what Electron saw.
 */
function withV8PatternLimit(): void {
  globalThis.RegExp = new Proxy(NativeRegExp, {
    construct(target, args: [string | RegExp, string?]) {
      const source = typeof args[0] === 'string' ? args[0] : args[0].source
      if (source.length > 64_000) {
        throw new SyntaxError(`Invalid regular expression: /${source.slice(0, 40)}...`)
      }
      return Reflect.construct(target, args)
    }
  })
}

describe('brand step on large values (BAD-1993)', () => {
  beforeEach(() => {
    setForkBrandEnabled(true)
    withV8PatternLimit()
  })
  afterEach(() => {
    globalThis.RegExp = NativeRegExp
    setForkBrandEnabled(false)
  })

  it('keeps three pasted 100 KB logs as written and brands the text around them, through the real i18n', () => {
    const [a, b, c] = ['a', 'b', 'c'].map(pastedLog)
    expect(a!.length).toBeGreaterThan(100_000)
    const { i18n } = createOrcaI18n({ loadCatalog: () => undefined, englishResources: {} })
    const shown = i18n.t('chat.pasted', {
      defaultValue: 'Orca received: {{a}}{{b}}{{c}} (from Orca)',
      a,
      b,
      c,
      interpolation: { escapeValue: false }
    })
    expect(shown).toBe(`Blackfish received: ${a}${b}${c} (from Blackfish)`)
    expect(forkBrandTranslation(`Quit Orca ${a}`, 'k', { a, b, c })).toBe(`Quit Blackfish ${a}`)
  })

  it('picks the earliest kept value, the longest at a tie, and brands every gap', () => {
    expect(
      forkBrandTextKeeping('Orca on Orca Box and Orca Box Two, then Orca', [
        'Orca Box',
        'Orca Box Two'
      ])
    ).toBe('Blackfish on Orca Box and Orca Box Two, then Blackfish')
  })

  it('gives text back instead of throwing', () => {
    expect(forkBrandTextKeeping(undefined as unknown as string, ['Orca'])).toBeUndefined()
    expect(forkBrandTextKeeping('Quit Orca', null as unknown as string[])).toBe('Quit Blackfish')
    expect(forkBrandText(42 as unknown as string)).toBe(42)
  })
})
