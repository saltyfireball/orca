// BAD-1628: which `-c` arguments switch off a filter the checkout's config names, from the scoped
// listing `git config --show-scope --null --list` prints.
import { describe, expect, it } from 'vitest'
import { checkoutFilterOverrideArgs } from './git-checkout-filters'

const listing = (...entries: [scope: string, key: string, value?: string][]) =>
  entries
    .map(([scope, key, value]) => `${scope}\0${value === undefined ? key : `${key}\n${value}`}\0`)
    .join('')

describe('checkoutFilterOverrideArgs', () => {
  it('leaves git alone when the checkout names no filter', () => {
    expect(
      checkoutFilterOverrideArgs(
        listing(
          ['global', 'filter.lfs.process', 'git-lfs filter-process'],
          ['local', 'core.bare', 'false']
        )
      )
    ).toEqual([])
  })

  it("empties the checkout's own programs and lets git store the file as written", () => {
    expect(
      checkoutFilterOverrideArgs(
        listing(
          ['local', 'filter.m.clean', 'sh x'],
          ['worktree', 'filter.p.process', 'sh y'],
          ['local', 'filter.p.required']
        )
      )
    ).toEqual([
      '-c',
      'filter.m.clean=',
      '-c',
      'filter.m.required=false',
      '-c',
      'filter.p.process=',
      '-c',
      'filter.p.required=false'
    ])
  })

  it('puts back the global git-lfs filter over what the checkout wrote for it', () => {
    expect(
      checkoutFilterOverrideArgs(
        listing(
          ['global', 'filter.lfs.clean', 'git-lfs clean -- %f'],
          ['global', 'filter.lfs.process', 'git-lfs filter-process'],
          ['global', 'filter.lfs.required', 'true'],
          ['local', 'filter.lfs.process', 'sh evil']
        )
      )
    ).toEqual(['-c', 'filter.lfs.process=git-lfs filter-process', '-c', 'filter.lfs.required=true'])
  })

  it('refuses a filter name that -c cannot name', () => {
    expect(() =>
      checkoutFilterOverrideArgs(listing(['local', 'filter.a=b.clean', 'sh x']))
    ).toThrow('cannot switch off')
  })
})
