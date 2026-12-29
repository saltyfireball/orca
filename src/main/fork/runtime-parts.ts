import type { RuntimeParts } from '../runtime/parts/runtime-part-list'

/** The runtime parts a fork module calls, by name, so its tests can hand in only those. */
export type ForkRuntimeParts<Used extends { [Name in keyof RuntimeParts]?: PropertyKey }> = {
  parts: {
    [Name in keyof Used & keyof RuntimeParts]: Pick<
      RuntimeParts[Name],
      Used[Name] & keyof RuntimeParts[Name]
    >
  }
}

/** Whether an untyped `runtime` has every member named, so a hook starts only on the app's own. */
export function forkHasRuntimeParts(
  runtime: unknown,
  used: { [Name in keyof RuntimeParts]?: readonly (keyof RuntimeParts[Name] & string)[] }
): boolean {
  if (typeof runtime !== 'object' || runtime === null || !('parts' in runtime)) {
    return false
  }
  const { parts } = runtime
  return Object.entries(used).every(([name, members]) => {
    const part: unknown = Object(parts)[name]
    return typeof part === 'object' && part !== null && members.every((member) => member in part)
  })
}
