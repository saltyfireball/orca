// BAD-2210 (FORK.md "Wakes with no person are limited"): shared by the host, the CLI and the wire.

/** Wakes in a row a chat takes with no message from a person, unless the owner set another number. */
export const WAKE_LIMIT_DEFAULT = 20
export const WAKE_LIMIT_MAX = 1000
/** `orca guards wake-limit default <n>`: every chat with no number of its own. */
export const WAKE_LIMIT_DEFAULT_TARGET = 'default'

export type ForkWakeLimitResult = {
  target: 'default' | 'chat' | 'automation' | 'bot'
  id: string
  name: string
  /** 0 is no limit; null follows the default again. */
  limit: number | null
  defaultLimit: number
}

export type ForkWakeLimitRow = {
  chatId: string
  title: string
  /** Wakes since a person last wrote. */
  count: number
  held: boolean
}

export type ForkWakeLimitList = {
  defaultLimit: number
  chats: ForkWakeLimitRow[]
}
