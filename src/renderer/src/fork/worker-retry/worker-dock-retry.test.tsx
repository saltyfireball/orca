// @vitest-environment happy-dom
// BAD-1394 (BAD-681's retry line): a worker's row on the worker island above the chat composer
// says which retry it is, why its worker ended and whether Orca waits, restarted it or gave up.
// The row goes through the snapshot schema the host sends, then the island's own row component,
// so this test fails at import if an upstream merge removes that component again.
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NativeChatWorkerDockFrame } from '@/components/native-chat/tools/tasks/dock/NativeChatWorkerDockFrame'
import { WorkerDockRow } from '@/components/native-chat/tools/tasks/dock/WorkerDockRow'
import {
  WorkerDockSnapshot,
  type WorkerDockEntry
} from '../../../../shared/orchestration/dock/worker-dock'

afterEach(cleanup)

function row(
  state: WorkerDockEntry['state'],
  forkRetry?: WorkerDockEntry['forkRetry']
): Record<string, unknown> {
  return {
    kind: 'worker',
    id: 'home/source/worker/attempt-1',
    dispatchId: 'attempt-1',
    source: 'source',
    name: 'Importer',
    title: 'Port the importer',
    agent: 'claude',
    model: null,
    state,
    changedAt: null,
    startedAt: null,
    reason: null,
    settlement: state === 'failed' ? 'failure-1' : null,
    resultId: null,
    stoppable: state === 'running',
    ownerActionsAvailable: true,
    ...(forkRetry ? { forkRetry } : {})
  }
}

/** The row as the host sends it in a dock snapshot, rendered by the island's row. */
function line(state: WorkerDockEntry['state'], forkRetry?: WorkerDockEntry['forkRetry']) {
  const snapshot = WorkerDockSnapshot.parse({
    revision: 1,
    expired: false,
    identities: [],
    rows: [row(state, forkRetry)],
    anchor: null
  })
  const view = render(
    <TooltipProvider>
      <NativeChatWorkerDockFrame>
        <WorkerDockRow
          row={snapshot.rows[0]}
          mixed={false}
          visible
          pending={false}
          onOpen={() => {}}
          onAction={() => {}}
        />
      </NativeChatWorkerDockFrame>
    </TooltipProvider>
  )
  return {
    retry: view.container.querySelector('[data-retry-state]'),
    open: view.container.querySelector('[data-worker-dock-open]')
  }
}

describe('the retry line of a worker on the worker island', () => {
  it('shows a waiting retry with its try, time and reason', () => {
    const dueAt = new Date(2026, 10, 23, 14, 5).toISOString()
    const { retry, open } = line('failed', {
      attempt: 1,
      reason: 'the worker process exited',
      state: 'waiting',
      side: 'ended',
      dueAt
    })
    const text = `Retry 1 waits until ${new Date(dueAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}: the worker process exited`
    expect(retry?.getAttribute('data-retry-state')).toBe('waiting')
    expect(retry?.textContent).toBe(`${text} · Claude`)
    expect(retry?.getAttribute('title')).toBe(text)
    expect(open?.getAttribute('aria-label')).toContain(text)
    expect(retry?.className).not.toContain('text-destructive')
  })

  it('shows a restart on the worker that ended and on the worker it started', () => {
    expect(
      line('failed', { attempt: 2, reason: 'a provider error', state: 'restarted', side: 'ended' })
        .retry?.textContent
    ).toBe('Restarted as retry 2: a provider error · Claude')
    expect(
      line('running', {
        attempt: 2,
        reason: 'a provider error',
        state: 'restarted',
        side: 'restart'
      }).retry?.textContent
    ).toBe('Retry 2, started after: a provider error · Claude')
  })

  it('shows that Orca gave up, and why, as a failure', () => {
    const { retry } = line('failed', {
      attempt: 2,
      reason: 'the worker process exited',
      state: 'gave-up',
      side: 'ended',
      detail: 'the limit was reached'
    })
    expect(retry?.textContent).toBe(
      'Gave up at retry 2 (the limit was reached): the worker process exited · Claude'
    )
    expect(retry?.className).toContain('text-destructive')
  })

  it('adds no line for a worker without a retry', () => {
    expect(line('failed').retry).toBeNull()
  })
})
