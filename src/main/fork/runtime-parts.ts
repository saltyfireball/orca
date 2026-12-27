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
