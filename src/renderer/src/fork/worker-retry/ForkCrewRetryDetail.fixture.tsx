import { defineFixture } from '../../component-fixtures/component-fixture'
import type { ForkCrewRetryState } from '../../../../shared/fork/worker-retry-crew'
import { ForkCrewRetryDetail } from './ForkCrewRetryDetail'

// Upstream v1.4.287 removed the crew row these lines sat in, so each shows in a details list of its own.
function Detail({ retry }: { retry: ForkCrewRetryState }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
      <ForkCrewRetryDetail retry={retry} />
    </dl>
  )
}

// BAD-681: the retry line of workers in each retry state.
export const states = defineFixture({
  width: 420,
  render: () => (
    <div className="flex flex-col gap-3 p-3">
      <Detail
        retry={{
          attempt: 1,
          reason: 'the worker process exited',
          state: 'waiting',
          side: 'ended',
          dueAt: new Date(Date.now() + 30_000).toISOString()
        }}
      />
      <Detail
        retry={{
          attempt: 1,
          reason: 'the worker process exited',
          state: 'restarted',
          side: 'ended'
        }}
      />
      <Detail
        retry={{
          attempt: 1,
          reason: 'the worker process exited',
          state: 'restarted',
          side: 'restart'
        }}
      />
      <Detail
        retry={{
          attempt: 2,
          reason: 'the agent hit a provider error',
          state: 'gave-up',
          side: 'ended',
          detail: 'the limit was reached'
        }}
      />
    </div>
  )
})
