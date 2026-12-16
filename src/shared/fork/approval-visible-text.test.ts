// BAD-1856: each class of hidden character is drawn as a mark, ordinary right-to-left and joined
// text stays as written, and the approval itself is never changed.
import { describe, expect, it } from 'vitest'
import {
  approvalCutAmount,
  approvalShownFields,
  approvalVisibleText
} from './approval-visible-text'

describe('approvalVisibleText', () => {
  it('marks a right-to-left override', () => {
    const shown = approvalVisibleText('cat notes\u202Etxt.exe')
    expect(shown.text).toBe('cat notes[U+202E]txt.exe')
    expect(shown.kinds).toEqual(['direction'])
  })

  it('marks isolates and a direction mark in text with no right-to-left letters', () => {
    expect(approvalVisibleText('a\u2066b\u2069c\u200Fd').text).toBe('a[U+2066]b[U+2069]c[U+200F]d')
  })

  it('marks zero-width characters, a byte order mark and a lone joiner', () => {
    const shown = approvalVisibleText('rm\u200B -rf\uFEFF /tmp/x\u200D')
    expect(shown.text).toBe('rm[U+200B] -rf[U+FEFF] /tmp/x[U+200D]')
    expect(shown.marked).toBe(3)
    expect(shown.kinds).toEqual(['zero-width'])
  })

  it('shows an escape sequence as text', () => {
    const shown = approvalVisibleText('echo \u001b[8mhidden\u001b[0m ok\r')
    expect(shown.text).toBe('echo [U+001B][8mhidden[U+001B][0m ok[U+000D]')
    expect(shown.kinds).toEqual(['control'])
  })

  it('marks Unicode tag characters and a run of variation selectors after ASCII', () => {
    expect(approvalVisibleText('ls\u{E0072}\u{E006D}').text).toBe('ls[U+E0072][U+E006D]')
    expect(approvalVisibleText('a\uFE0F').text).toBe('a[U+FE0F]')
  })

  it('keeps tabs and line breaks', () => {
    expect(approvalVisibleText('a\tb\nc')).toEqual({ text: 'a\tb\nc', marked: 0, kinds: [] })
  })

  it('leaves ordinary right-to-left text, joined script and emoji readable', () => {
    for (const text of [
      'echo "\u05E9\u05DC\u05D5\u05DD \u05E2\u05D5\u05DC\u05DD"',
      'echo "\u05E9\u05DC\u05D5\u05DD\u200F (1)"',
      'echo "\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645"',
      'echo "\u{1F469}\u200D\u{1F4BB} \u2764\uFE0F"'
    ]) {
      expect(approvalVisibleText(text)).toEqual({ text, marked: 0, kinds: [] })
    }
  })
})

describe('approvalShownFields', () => {
  it('marks a copy and leaves the approval byte for byte as the agent sent it', () => {
    const detail = JSON.stringify({ command: 'git push\u202E niam nigiro' })
    const approval = { title: 'Run a command?', detail, options: [{ label: 'Allow', send: 'a' }] }
    const before = JSON.stringify(approval)
    const shown = approvalShownFields(approval)
    expect(shown.marked).toBe(1)
    expect(shown.approval.detail).toContain('[U+202E]')
    expect(shown.approval.options).toBe(approval.options)
    expect(JSON.stringify(approval)).toBe(before)
    expect(approval.detail).toBe(detail)
  })

  it('returns the same object when nothing is hidden', () => {
    const approval = { title: 'Run a command?', detail: 'ls' }
    expect(approvalShownFields(approval).approval).toBe(approval)
  })
})

describe('approvalCutAmount', () => {
  it('says how much a cut preview leaves out', () => {
    expect(approvalCutAmount('abcdef\nghi', 'abc\u2026')).toEqual({ characters: 7, lines: 1 })
    expect(approvalCutAmount('abc', 'abc')).toBeNull()
  })
})
