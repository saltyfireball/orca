// Update channel (BAD-905, FORK.md "Dev build lane"): which builds the app offers itself. `release`
// is the fork's GitHub releases only; `dev` also takes the newest dev build when it is newer than
// both the running app and the newest release. Self-contained so the renderer and main share it.

export const FORK_UPDATE_CHANNELS = ['release', 'dev'] as const
export type ForkUpdateChannel = (typeof FORK_UPDATE_CHANNELS)[number]

export type ForkUpdateChannelSettings = {
  /** Fork (BAD-905): `release` (default) offers releases; `dev` also offers the newest dev build. */
  forkUpdateChannel?: ForkUpdateChannel
}

/** A dev build's release tag: `dev-` and the first twelve characters of its commit. */
export const FORK_DEV_TAG_RE = /^dev-[0-9a-f]{12}$/

export function forkUpdateChannel(settings: unknown): ForkUpdateChannel {
  const value: unknown =
    typeof settings === 'object' && settings !== null
      ? Reflect.get(settings, 'forkUpdateChannel')
      : undefined
  return value === 'dev' ? 'dev' : 'release'
}
