// Fork (BAD-1996): the phone engine profile and the host data harness, for the release preflight
// (config/scripts/fork/phone-checks.mjs). Tests run on an engine without the built-ins the phone
// lacks, and *.compat.tsx files are included.
import { defineConfig, mergeConfig } from 'vitest/config'
import base from './vitest.config'

export default mergeConfig(
  base,
  defineConfig({
    test: {
      setupFiles: ['./src/fork/phone-compat/phone-engine-setup.ts'],
      include: ['src/**/*.compat.tsx'],
      // The first draw loads the whole screen's module graph, which takes more than the default
      // 5s on a release runner busy with the other preflight lanes.
      testTimeout: 60_000,
      // They compare an install against the engine's own method, which the profile hides.
      exclude: [
        'src/fork/runtime/array-copy-methods-polyfill.test.ts',
        'src/mobile-web-shell/bridge/page-lifecycle/older-webview-polyfills.test.ts'
      ]
    }
  })
)
