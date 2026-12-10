import type { HandlerGroup } from '../dispatch/handler-group-manifest'

/** Keys an upstream group also registers, where the fork's handler serves both: `webhooks list`
 *  (SLRM-2445), and `bot set` (BAD-635), which upstream 1.4.304 added for --model and --effort only. */
export const FORK_SHARED_HANDLER_KEYS: ReadonlySet<string> = new Set(['webhooks list', 'bot set'])

/** Upstream groups without the keys the fork's handlers take over: neither declared nor loaded, so
 *  each group still exports exactly its keys (the fork's handler imports upstream's directly). */
export function withoutForkSharedHandlerKeys(
  groups: readonly HandlerGroup[]
): readonly HandlerGroup[] {
  return groups.map((group) => ({
    ...group,
    keys: group.keys.filter((key) => !FORK_SHARED_HANDLER_KEYS.has(key)),
    load: async () =>
      Object.fromEntries(
        Object.entries(await group.load()).filter(([key]) => !FORK_SHARED_HANDLER_KEYS.has(key))
      )
  }))
}
