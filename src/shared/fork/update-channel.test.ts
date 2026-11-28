import { describe, expect, it } from 'vitest'
import { FORK_DEV_TAG_RE, forkUpdateChannel } from './update-channel'

describe('forkUpdateChannel', () => {
  it('defaults to release and takes only the two known values', () => {
    expect(forkUpdateChannel(undefined)).toBe('release')
    expect(forkUpdateChannel({})).toBe('release')
    expect(forkUpdateChannel({ forkUpdateChannel: 'dev' })).toBe('dev')
    expect(forkUpdateChannel({ forkUpdateChannel: 'release' })).toBe('release')
    expect(forkUpdateChannel({ forkUpdateChannel: 'nightly' })).toBe('release')
  })

  it('matches only the dev tags the build script makes', () => {
    expect(FORK_DEV_TAG_RE.test('dev-0123456789ab')).toBe(true)
    expect(FORK_DEV_TAG_RE.test('dev-0123456789a')).toBe(false)
    expect(FORK_DEV_TAG_RE.test('v1.4.280001')).toBe(false)
  })
})
