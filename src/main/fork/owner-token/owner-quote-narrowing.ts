// BAD-1725 (FORK.md "Fleet view"): a short yes the owner put off or narrowed is not a yes for now.
// A deferral word (tomorrow, tonight, next week, a weekday) beside the answer, or in a later
// sentence, holds it whatever the message's length; in a short message a short answer passes only
// with plain assent beside it (go ahead, thanks, ok), so 'yes, on staging' goes back to the owner.

/** Words that put the answer off to a later time. */
export const DEFERRAL = new Set([
  'tomorrow',
  'tmrw',
  'tmr',
  'tonight',
  'soon',
  'eventually',
  'someday',
  'sometime',
  'afterwards',
  'afterward',
  'next',
  'weekend',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
  'lunch',
  'dinner',
  'breakfast',
  'eod',
  'eow'
])

/** Words that only agree, thank or point at the ask: they add nothing the answer leaves out. */
const ASSENT = new Set([
  'yes',
  'yeah',
  'yep',
  'yup',
  'sure',
  'ok',
  'okay',
  'k',
  'fine',
  'go',
  'ahead',
  'please',
  'pls',
  'thanks',
  'thank',
  'thx',
  'ty',
  'you',
  'and',
  'do',
  'it',
  'that',
  'this',
  'them',
  'all',
  'approved',
  'approve',
  'confirmed',
  'confirm',
  'proceed',
  'sounds',
  'good',
  'great',
  'perfect',
  'right',
  'alright',
  'absolutely',
  'definitely',
  'of',
  'course',
  'correct',
  'agreed',
  'also',
  'too',
  'as',
  'well',
  'both'
])

/** Words that point a short answer at the ask it names (`yes for #12`, `yes on item 12`); a message
 *  that names its ask may name other asks' numbers too (`yes for #12, and yes for #13`). */
const POINTING = ['item', 'for', 'on', 're']

/** Whether a word beside a short answer, in its sentences or a later one, is more than assent.
 *  `sentences` are the message's sentences as words; `start` and `length` place the answer. */
export function narrowsShortAnswer(
  sentences: readonly (readonly string[])[],
  start: number,
  length: number,
  nameWords: readonly string[]
): boolean {
  const allowed = new Set([...ASSENT, ...nameWords, ...(nameWords.length > 0 ? POINTING : [])])
  let offset = 0
  let reached = false
  for (const words of sentences) {
    const end = offset + words.length
    reached ||= end > start
    if (reached) {
      for (let at = offset; at < end; at++) {
        const word = words[at - offset]!
        const pointer = nameWords.length > 0 && /^\p{N}+$/u.test(word)
        if ((at < start || at >= start + length) && !allowed.has(word) && !pointer) {
          return true
        }
      }
    }
    offset = end
  }
  return false
}
