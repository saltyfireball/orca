import { defineConfig } from 'vitest/config'

export default defineConfig({
  // A string tsconfig skips the lookup, which otherwise climbs to the desktop app's tsconfig.
  oxc: { tsconfig: false },
  // Sources imported from sibling packages and the desktop resolve `zod` to one copy.
  resolve: { dedupe: ['zod'] },
  // Each test file starts the real Worker in workerd; give the first start room to boot.
  test: { include: ['test/**/*.test.ts'], testTimeout: 90_000, hookTimeout: 120_000 }
})
