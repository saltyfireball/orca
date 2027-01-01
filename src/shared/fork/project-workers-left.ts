// BAD-2369 (FORK.md): the workers a removed project's chats started in other projects, which go on
// after the chat they report to is gone.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const ForkProjectWorkersLeftParams = lazyZodSchema(() =>
  z.object({
    /** `hostId` picks one of several rows with this id; a paired server's own rows need none. */
    projects: z
      .array(z.object({ repoId: z.string().min(1), hostId: z.string().optional() }))
      .min(1)
      .max(500)
  })
)

export const ForkProjectWorkersStopParams = lazyZodSchema(() =>
  z.object({ dispatchIds: z.array(z.string().min(1)).min(1).max(500) })
)

export type ForkProjectWorkerLeft = {
  dispatchId: string
  name: string
  /** The project or folder it works in; null while its workspace is not known. */
  project: string | null
  /** The paired server it runs on. */
  server?: string
}

export type ForkProjectWorkersLeft = { workers: ForkProjectWorkerLeft[] }
/** The workers whose stop was not confirmed. */
export type ForkProjectWorkersStopped = { notStopped: string[] }
