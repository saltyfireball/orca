// BAD-1993: Copy report carries the newest crash records, newest first, with the app's version, and no
// computer names.
import { describe, expect, it } from 'vitest'
import { crashReportText } from './crash-report-text'
import { crashFirstLine } from './crash-first-line'

describe('crash report (BAD-1993)', () => {
  it('lists the newest crashes first and only crash records', () => {
    const at = (iso: string) => Date.parse(iso)
    const text = crashReportText(
      {
        appVersion: '0.0.79',
        buildNumber: '20261219090000',
        platform: 'ios 27.3',
        pairedComputers: 3,
        safeMode: true,
        now: at('2026-12-19T09:00:00Z')
      },
      [
        {
          id: 'a',
          ts: at('2026-12-19T07:49:06Z'),
          level: 'error',
          message: 'm',
          code: 'native-render-failed',
          detail: '/index: TypeError\nTypeError: x is not a function'
        },
        {
          id: 'b',
          ts: at('2026-12-19T08:00:00Z'),
          level: 'info',
          message: 'resumed',
          code: 'app-resumed'
        },
        {
          id: 'c',
          ts: at('2026-12-19T08:10:00Z'),
          level: 'error',
          message: 'm',
          code: 'native-render-failed',
          detail: '/settings: TypeError'
        }
      ]
    )
    expect(text).toContain('App: 0.0.79 (20261219090000)')
    expect(text).toContain('Paired computers: 3')
    expect(text).toContain('Safe mode: yes')
    expect(text.indexOf('/settings')).toBeLessThan(text.indexOf('/index'))
    expect(text).not.toContain('resumed')
  })

  it("names the error's first line, capped, and survives an unreadable message", () => {
    expect(crashFirstLine(new TypeError('kept.toSorted is not a function\nsecond line'))).toBe(
      'TypeError: kept.toSorted is not a function'
    )
    expect(crashFirstLine(new Error('x'.repeat(500))).length).toBe(300)
    const unreadable = new Error('hidden')
    Object.defineProperty(unreadable, 'message', {
      get() {
        throw new Error('no')
      }
    })
    expect(crashFirstLine(unreadable)).toBe('Error: (unreadable)')
    expect(crashFirstLine('text')).toBe('Thrown: string')
  })
})
