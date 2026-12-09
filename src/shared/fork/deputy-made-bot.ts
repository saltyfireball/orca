// The owner's deputy (BAD-1505): the record on a bot the deputy made for the owner. Kept apart from
// deputy.ts so the bot record schema does not load the deputy's RPC params.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const ForkMadeByDeputySchema = lazyZodSchema(() =>
  z.object({
    bot: z.string().min(1).max(200),
    botId: z.string().min(1).max(200),
    ownerName: z.string().max(80).optional(),
    /** The machine the deputy runs on, when it made the bot on another one. */
    host: z.string().max(200).optional(),
    at: z.number()
  })
)
export type ForkMadeByDeputy = z.infer<typeof ForkMadeByDeputySchema>
