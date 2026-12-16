import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // A string tsconfig skips the lookup, which otherwise climbs to the desktop app's tsconfig.
  oxc: { tsconfig: false },
  resolve: {
    dedupe: ['zod'],
    // The contract's scalars from source, as the Worker's bundle reads them (wrangler.jsonc alias).
    alias: {
      '@orca-cloud/push-contract': fileURLToPath(new URL('../../packages/push-contract/src/index.ts', import.meta.url))
    }
  },
  // Each test file starts the Worker in workerd (wrangler's local runtime, test/worker-harness.ts).
  test: { include: ['test/**/*.test.ts'], testTimeout: 60_000, hookTimeout: 120_000 }
})
