import { describe, expect, it } from 'vitest'
import { isUpdatePreparing } from './update-preparing'

describe('isUpdatePreparing', () => {
  it('is false while bytes are still arriving', () => {
    expect(isUpdatePreparing({ state: 'downloading', percent: 0 })).toBe(false)
    expect(isUpdatePreparing({ state: 'downloading', percent: 99 })).toBe(false)
  })

  it('is true once the download hits 100 and update-downloaded has not come', () => {
    expect(isUpdatePreparing({ state: 'downloading', percent: 100 })).toBe(true)
  })

  it('is false in every other state', () => {
    expect(isUpdatePreparing({ state: 'downloaded' })).toBe(false)
    expect(isUpdatePreparing({ state: 'idle' })).toBe(false)
    expect(isUpdatePreparing({ state: 'error' })).toBe(false)
  })
})
