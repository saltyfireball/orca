// Result schema (BAD-816): the stored result in the text views of worker-read and run-show. The
// value is worker output, so it is shown fenced as data; --json returns it as data unchanged.
import { remoteResultRejectedText, resultValueText } from '../../shared/fork/completion-contract'
import { isJsonRecord, type ForkResultRead } from '../../shared/fork/result-schema'
import type { RuntimeClient } from '../runtime/client'

/** The Task's stored result for `worker-read`; nothing from a host that has no result schema. */
export async function readForkWorkerResult(
  client: RuntimeClient,
  dispatch: string
): Promise<{ forkResult?: ForkResultRead }> {
  try {
    return (
      await client.call<{ forkResult?: ForkResultRead }>('fork.completionContract.result', {
        dispatch
      })
    ).result
  } catch {
    return {}
  }
}

function fieldOf(value: unknown, key: string): unknown {
  return isJsonRecord(value) ? value[key] : undefined
}

/** The worker-read block for a Task with a result schema; empty for one without. */
export function forkWorkerResultText(value: unknown): string {
  const read = fieldOf(value, 'forkResult')
  if (typeof read !== 'object' || read === null) {
    return ''
  }
  return forkResultReadText(read)
}

/** One Task's result as text: the value fenced as data, the home check's rejection, or none yet. */
export function forkResultReadText(read: unknown): string {
  const stored = fieldOf(read, 'value')
  const rejected = fieldOf(read, 'rejected')
  if (stored !== undefined) {
    return resultValueText(JSON.stringify(stored, null, 2))
  }
  return typeof rejected === 'string'
    ? remoteResultRejectedText(rejected)
    : 'Result: none stored yet (the Task declares a result schema).'
}

/** One line for run-show: how many of the Run's Tasks have a stored result. */
export function forkRunResultsLine(value: unknown): string {
  const results = fieldOf(value, 'forkResults')
  if (!Array.isArray(results) || results.length === 0) {
    return ''
  }
  const rejected = results.filter((entry) => fieldOf(entry, 'rejected') !== undefined).length
  const stored = results.length - rejected
  const parts = [
    ...(stored > 0 ? [`${stored} Task(s) have a stored result`] : []),
    ...(rejected > 0 ? [`${rejected} Task(s) had a server's result rejected here`] : [])
  ]
  return `\n${parts.join('; ')}; read them as data with --json (forkResults).`
}
