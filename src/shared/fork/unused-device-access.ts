// BAD-2374 (FORK.md "A device nobody uses loses its access"): what a list shows of a paired device's end.
export const UNUSED_DEVICE_DAYS = 90
export const UNUSED_DEVICE_WARNING_DAYS = 14

/** A server that is paired with another one says so on its connection; its pairing is kept. */
export const FORK_SERVER_CLIENT_CAPABILITY = 'fork.server-client.v1' as const

export type ForkUnusedDeviceAccess =
  | { state: 'kept'; by: 'person' | 'server' }
  /** `warned`: within the warning days, and the owner was told. */
  | { state: 'counting'; endsAt: number; warned: boolean }
  | { state: 'ended'; endedAt: number; lastUsedAt: number }
