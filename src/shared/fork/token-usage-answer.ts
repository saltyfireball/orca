// Token usage (FORK.md, BAD-1367): a paired server's answer, checked field by field before it is
// counted. Names lose control characters (terminal escapes among them); a row past the limits is dropped.
import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  FORK_TOKEN_USAGE_ERROR_MAX,
  type ForkTokenUsageMachineReply,
  type ForkTokenUsageRow
} from './token-usage'

const MAX_ROWS = 5000
const MAX_MODELS = 50

// oxlint-disable-next-line no-control-regex -- removing control characters is the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g

const name = (max: number) =>
  z
    .string()
    .max(max)
    .transform((text) => text.replace(CONTROL, ' '))
const count = () => z.number().finite().min(0)

const countsSchema = lazyZodSchema(() =>
  z.object({
    messages: count(),
    input: count(),
    cacheRead: count(),
    cacheWrite: count(),
    output: count()
  })
)

const rowSchema = lazyZodSchema(() =>
  z.object({
    key: name(300),
    kind: z.enum(['chat', 'worker', 'other']),
    bot: name(200).nullable(),
    orcaSessionId: name(200).optional(),
    dispatchId: name(200).optional(),
    taskId: name(200).optional(),
    item: z.object({ number: z.number().int().min(0), title: name(200) }).optional(),
    name: name(200).optional(),
    sessions: z.number().int().min(0),
    models: z
      .record(name(200), countsSchema)
      .refine((models) => Object.keys(models).length <= MAX_MODELS)
  })
)

const windowSchema = lazyZodSchema(() =>
  z.object({
    label: z.string().max(10),
    sinceMs: z.number().finite(),
    rows: z.array(z.unknown()).max(MAX_ROWS)
  })
)

const answerSchema = lazyZodSchema(() =>
  z.object({
    now: z.number().finite(),
    files: z.number().int().min(0),
    windows: z.array(windowSchema).max(4)
  })
)

const readingSchema = lazyZodSchema(() =>
  z.object({ now: z.number().finite(), reading: z.literal(true) })
)

const failedSchema = lazyZodSchema(() =>
  z.object({ now: z.number().finite(), failed: name(FORK_TOKEN_USAGE_ERROR_MAX) })
)

/** The server's answer, or null when it is not the shape this build reads. Bad rows are dropped. */
export function parseForkTokenUsageReply(answer: unknown): ForkTokenUsageMachineReply | null {
  const reading = readingSchema.safeParse(answer)
  if (reading.success) {
    return reading.data
  }
  const failed = failedSchema.safeParse(answer)
  if (failed.success) {
    return failed.data
  }
  const parsed = answerSchema.safeParse(answer)
  if (!parsed.success) {
    return null
  }
  return {
    ...parsed.data,
    windows: parsed.data.windows.map((window) => ({
      ...window,
      rows: window.rows.flatMap((row): ForkTokenUsageRow[] => {
        const result = rowSchema.safeParse(row)
        return result.success ? [result.data] : []
      })
    }))
  }
}
