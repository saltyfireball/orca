import type { ForkGoalWaiting } from '../../../../shared/fork/goal-loop-wire'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { ForkGoalWaitTabMark } from './ForkGoalWait'

const now = Date.now()
const wait = (kind: ForkGoalWaiting['kind'], prNumber?: number): ForkGoalWaiting => ({
  kind,
  since: now,
  until: now + 2 * 60 * 60_000,
  ...(prNumber ? { prNumber } : {})
})
const goals = [
  { id: 'chat-checks', kind: 'chat' as const, waiting: wait('checks', 12) },
  { id: 'chat-command', kind: 'chat' as const, waiting: wait('command') }
]
const titles: [sessionId: string, title: string][] = [
  ['chat-checks', 'Fix the parser'],
  ['chat-command', 'Migrate the docs'],
  ['chat-none', 'No goal']
]

export const waits = defineFixture({
  width: 320,
  setup: () => {
    window.api.forkGoalWaits = { list: async () => goals, onChanged: () => () => {} }
  },
  render: () => (
    <div className="flex flex-col gap-2 p-2 text-xs">
      {titles.map(([sessionId, title]) => (
        <div key={sessionId} className="flex items-center">
          <span className="mr-1 truncate">{title}</span>
          <ForkGoalWaitTabMark tabId="tab" sessionId={sessionId} />
        </div>
      ))}
    </div>
  )
})
