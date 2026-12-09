// Worker archive (FORK.md, BAD-1038): the bot that started a worker on a paired server, sent along
// by the machine that started it, because the server sees no bot chat of its own. BAD-1222 adds the
// coordinator's chat, so the server can name whose Run its worker works.
import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const ForkStartedByBotShape = {
  /** Fork (BAD-1038): the bot whose chat started this worker on another machine. */
  forkStartedByBot: lazyZodSchema(() => z.string().trim().min(1).max(200).optional()),
  /** Fork (BAD-1222): the coordinator's chat (its Orca session id) on the machine that started it. */
  forkCoordinatorChat: lazyZodSchema(() => z.string().trim().min(1).max(200).optional())
}
