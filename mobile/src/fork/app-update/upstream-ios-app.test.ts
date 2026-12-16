import { describe, expect, it } from 'vitest'
import { isUpstreamIosApp } from './upstream-ios-app'

describe('isUpstreamIosApp', () => {
  it('is true only for upstream bundle id', () => {
    expect(isUpstreamIosApp('com.stably.orca.mobile')).toBe(true)
    expect(isUpstreamIosApp('example.blackfish.blackfish')).toBe(false)
    expect(isUpstreamIosApp(undefined)).toBe(false)
    expect(isUpstreamIosApp(null)).toBe(false)
  })
})
