// BAD-2016 (FORK.md "Build slots"): the `orca gate` handler group, kept out of
// fork-handler-groups.ts so that file stays under its line budget.
import type { HandlerGroup } from '../dispatch/handler-group-manifest'

export const FORK_GATE_HANDLER_GROUP: HandlerGroup = {
  name: 'fork-gate',
  keys: ['gate run', 'gate list'],
  load: async () => (await import('./gate-handlers.js')).FORK_GATE_HANDLERS
}
