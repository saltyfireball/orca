// Worker retry policy (BAD-681, FORK.md): the retry line of a bot's worker row in the bot panel
// (BAD-1478), in the worker island's words and look (BAD-1394): red when Orca gave up on it.
import { cn } from '@/lib/class-names'
import type { ForkCrewRetryState } from '../../../../shared/fork/worker-retry-crew'
import { useForkWorkerDockRetry } from './worker-dock-retry'

export function ForkBotWorkerRetryLine({
  retry,
  before
}: {
  retry: ForkCrewRetryState
  /** The chat a search hit names first, so it survives truncation. */
  before?: string | null
}): React.JSX.Element | null {
  const line = useForkWorkerDockRetry({ forkRetry: retry })
  if (!line) {
    return null
  }
  return (
    <span
      className={cn(
        'block truncate text-2xs text-muted-foreground',
        line.gaveUp && 'text-destructive'
      )}
      data-bot-worker-retry=""
      data-retry-state={line.state}
      title={line.text}
    >
      {before ? `${before} · ${line.text}` : line.text}
    </span>
  )
}
