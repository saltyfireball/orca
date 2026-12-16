// BAD-1861 (FORK.md "An ordinary chat sets a saved wait"): `orca automations create --once --by
// <time>` from an agent chat with no --bot saves a one-time wait that wakes that same chat, kept by
// the host through a restart or an update as a bot's wait is.
import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const FORK_CHAT_WAIT_CREATE_METHOD = 'fork.chatWaits.create' as const

export const ForkChatWaitCreateParams = lazyZodSchema(() =>
  z.object({
    name: z.string().trim().min(1, 'Missing automation name').max(200),
    prompt: z.string().trim().min(1, 'Missing automation prompt').max(20_000),
    /** When it wakes the chat, ms since the epoch; the host refuses a time already past. */
    by: z.number().int().positive(),
    /** The chat the CLI runs in; the host acts only on the session it verified. */
    callerSessionId: z.string().min(1).max(512).optional()
  })
)

export type ForkChatWaitCreate = z.infer<typeof ForkChatWaitCreateParams>
