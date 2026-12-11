// BAD-1725: a short yes the owner put off or narrowed does not release a hard-gated ask now.
// `ownerWordsRefusal` is the check `readOwnerQuote` runs on the owner's message before any release.
import { expect, it } from 'vitest'
import { ownerWordsRefusal } from './owner-quote-check'

it('refuses a short yes with a deferral or scope beside it or after it', () => {
  expect(ownerWordsRefusal('yes, tomorrow', 'yes')).toBe('restricted')
  expect(ownerWordsRefusal('Yes tonight', 'yes')).toBe('restricted')
  expect(ownerWordsRefusal('yes, next week', 'yes')).toBe('restricted')
  expect(ownerWordsRefusal('yes after lunch', 'yes')).toBe('restricted')
  expect(ownerWordsRefusal('yes for the docs only', 'yes')).toBe('restricted')
  expect(ownerWordsRefusal('Yes. Tomorrow.', 'yes')).toBe('taken-back')
  expect(ownerWordsRefusal('yes, on staging', 'yes')).toBe('narrowed')
  expect(ownerWordsRefusal('yes in prod', 'yes')).toBe('narrowed')
  expect(ownerWordsRefusal('yes, just the docs', 'yes')).toBe('narrowed')
  expect(ownerWordsRefusal('Yes. The docs.', 'yes')).toBe('narrowed')
  expect(ownerWordsRefusal('go ahead, staging first please', 'go ahead')).toBe('restricted')
  // A deferral word holds a run taken from a long message that names the ask, too.
  const long = 'Yes for #12, the old snapshots can go since the new ones have been fine all week'
  expect(ownerWordsRefusal(`${long} tomorrow`, 'yes', { item: 12 })).toBe('restricted')
})

it('lets a plain yes, assent and the ask it names through', () => {
  expect(ownerWordsRefusal('yes', 'yes')).toBeNull()
  expect(ownerWordsRefusal('Yes!', 'yes')).toBeNull()
  expect(ownerWordsRefusal('yes, go ahead', 'yes')).toBeNull()
  expect(ownerWordsRefusal('Yes please, thanks!', 'yes')).toBeNull()
  expect(ownerWordsRefusal('ok sounds good', 'ok')).toBeNull()
  expect(ownerWordsRefusal('yes for #12', 'yes', { item: 12 })).toBeNull()
  expect(ownerWordsRefusal('Hmm, ok. Yes, delete it!', 'Yes, delete it')).toBeNull()
  expect(ownerWordsRefusal('Not the logs. Yes, delete it.', 'Yes, delete it')).toBeNull()
  // The whole message, scope and all, is what the owner said.
  expect(ownerWordsRefusal('yes, on staging', 'yes, on staging')).toBeNull()
  const long = 'Yes for #12, the old snapshots can go since the new ones have been fine all week'
  expect(ownerWordsRefusal(long, 'yes', { item: 12 })).toBeNull()
})
