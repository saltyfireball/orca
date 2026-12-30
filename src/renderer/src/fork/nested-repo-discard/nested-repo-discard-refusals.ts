// BAD-2248: which rows of a discard the host kept for a repository inside them, so the window can
// ask about those once more and report only the rest as failed.
import { readNestedRepoDiscardRefusal } from '#shared/fork/nested-repo-discard'
import type {
  BulkDiscardResult,
  DiscardAllResult,
  RefusedDiscard
} from '#shared/source-control/listing/source-control-discard-all-sequence'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'

export function nestedRepoDiscardRefusalOf(error: unknown): string | null {
  return readNestedRepoDiscardRefusal(readIpcErrorMessage(error))
}

type DiscardCalls = {
  discardMany: (paths: string[]) => Promise<BulkDiscardResult>
  discardOne: (path: string) => Promise<void>
}

export function collectNestedRepoRefusals(calls: DiscardCalls): DiscardCalls & {
  /** Takes the kept rows, and their errors, out of a finished discard. */
  take: (result: DiscardAllResult, errors: unknown[]) => RefusedDiscard[]
} {
  const kept = new Map<string, string>()
  return {
    discardMany: async (paths) => {
      const result = await calls.discardMany(paths)
      for (const { path, reason } of result.refused) {
        const refusal = readNestedRepoDiscardRefusal(reason)
        if (refusal) {
          kept.set(path, refusal)
        }
      }
      return result
    },
    discardOne: async (path) => {
      try {
        await calls.discardOne(path)
      } catch (error) {
        const refusal = nestedRepoDiscardRefusalOf(error)
        if (refusal) {
          kept.set(path, refusal)
        }
        throw error
      }
    },
    take: (result, errors) => {
      result.failed = result.failed.filter((path) => !kept.has(path))
      errors.splice(
        0,
        errors.length,
        ...errors.filter((error) => !nestedRepoDiscardRefusalOf(error))
      )
      return [...kept].map(([path, reason]) => ({ path, reason }))
    }
  }
}
