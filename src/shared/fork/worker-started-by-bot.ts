// Worker archive (FORK.md, BAD-1038): the bot that started a worker on a paired server, sent along
// by the machine that started it, because the server sees no bot chat of its own.
import { z } from 'zod'

export const ForkStartedByBotShape = {
  /** Fork (BAD-1038): the bot whose chat started this worker on another machine. */
  forkStartedByBot: z.string().trim().min(1).max(200).optional()
}
