import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { isOrcaRuntime } from './runtime-settle-hooks'

// BAD-2143: upstream renamed the runtime's members once, and the usage-limit carry-on (BAD-1059)
// and the own-removal check (BAD-1031) then never started, with no error.
it('knows the real runtime, so the services that need all of it start', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the services' runtime type is wider than the class
  expect(isOrcaRuntime(new OrcaRuntimeService() as never)).toBe(true)
})
