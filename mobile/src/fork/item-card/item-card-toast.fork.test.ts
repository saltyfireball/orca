// BAD-2034: the phone's move toast says what the host did on the items' Linear cards.
import { expect, it } from 'vitest'
import { forkWithItemCardLines } from './item-card-toast'

it('adds each card line the host answered with after the toast, and nothing for an older host', () => {
  const answer = {
    items: [{ uid: 'u1', eventId: 'e4', woke: false }],
    forkCards: ['Card ABC-50 moved to Done, with the proof as a comment.']
  }
  expect(forkWithItemCardLines('Marked Ship the thing done', answer)).toBe(
    'Marked Ship the thing done\nCard ABC-50 moved to Done, with the proof as a comment.'
  )
  expect(forkWithItemCardLines('Marked Ship the thing done', { items: [] })).toBe(
    'Marked Ship the thing done'
  )
  expect(forkWithItemCardLines('Marked Ship the thing done', null)).toBe(
    'Marked Ship the thing done'
  )
})
