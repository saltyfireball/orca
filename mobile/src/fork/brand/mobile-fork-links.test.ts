// BAD-1953: a Blackfish phone build's About screen links Blackfish's repository only, and Support
// opens Blackfish's issue page; an upstream build keeps upstream's links.
import { describe, expect, it } from 'vitest'
import {
  mobileForkAboutLinks,
  mobileForkReleasesUrl,
  mobileForkSupportUrl
} from './mobile-fork-links'

const UPSTREAM = [
  { key: 'website' as const, handle: 'orca.dev', url: 'https://orca.dev' },
  { key: 'source' as const, handle: 'stablyai/orca', url: 'https://github.com/stablyai/orca' },
  { key: 'social' as const, handle: '@orca_build', url: 'https://x.com/orca_build' }
]

describe('Blackfish phone links (BAD-1953)', () => {
  it('a Blackfish build shows only its own repository', () => {
    expect(mobileForkAboutLinks(UPSTREAM, true)).toEqual([
      {
        key: 'source',
        handle: 'saltyfireball/orca',
        url: 'https://github.com/saltyfireball/orca'
      }
    ])
    expect(mobileForkSupportUrl('https://github.com/stablyai/orca/issues', true)).toBe(
      'https://github.com/saltyfireball/orca/issues/new'
    )
    expect(mobileForkReleasesUrl('https://github.com/stablyai/orca/releases', true)).toBe(
      'https://github.com/saltyfireball/orca/releases'
    )
  })

  it('an upstream build keeps upstream links', () => {
    expect(mobileForkAboutLinks(UPSTREAM, false)).toEqual(UPSTREAM)
    expect(mobileForkSupportUrl('https://github.com/stablyai/orca/issues', false)).toBe(
      'https://github.com/stablyai/orca/issues'
    )
    expect(mobileForkReleasesUrl('https://github.com/stablyai/orca/releases', false)).toBe(
      'https://github.com/stablyai/orca/releases'
    )
  })
})
