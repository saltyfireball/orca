// BAD-2285 (FORK.md "An agent asks before it uses a tab a person opened"): what the host that runs a
// chat says of it when the chat's browser command goes to another computer. That computer trusts the
// word as far as it trusts the pairing; an older host sends none.
import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

const MAX_TEXT = 300
// A terminal's id holds its folder's path.
const MAX_OWNER = 8_192

export const ForkBrowserChatWord = lazyZodSchema(() =>
  z.object({
    /** The chat, terminal or agent program there an Allow counts for; null when that host cannot tell. */
    owner: z.string().min(1).max(MAX_OWNER).nullable(),
    /** Who asks, by name. */
    name: z.string().max(MAX_TEXT).nullable(),
    fullAccess: z.boolean(),
    /** No person started its turn, so nobody can be asked. */
    unattended: z.boolean()
  })
)
export type ForkBrowserChatWord = z.infer<typeof ForkBrowserChatWord>

export type ForkBrowserChatWordReply = { chat: ForkBrowserChatWord | null }
