// v1.4.311 merge: the fork's unpacked main chunk headroom went into the build guard's count but not
// the packaging check's copy, so the build passed and electron-builder refused the app. Both counts
// must stay the same.
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { MAX_UNPACKED_MAIN_CHUNKS } from '../../build-plugins/main-chunk-groups'

const require = createRequire(import.meta.url)

describe('fork unpacked main chunk budget', () => {
  it('is the same in the build guard and the packaged app check', () => {
    const packaged =
      require('../desktop-distribution/runtime-verification/verify-packaged-main-chunks.cjs') as {
        MAX_UNPACKED_MAIN_CHUNKS: number
      }
    expect(packaged.MAX_UNPACKED_MAIN_CHUNKS).toBe(MAX_UNPACKED_MAIN_CHUNKS)
  })
})
