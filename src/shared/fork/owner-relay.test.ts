// BAD-1545: the owner's hard gates read the wordings the first word lists missed, and a relayed
// reply names the owner's message it quotes in a form the host reads back.
import { describe, expect, it } from 'vitest'
import { ownerHardGates, readRelayedAnswer, relayedAnswerText } from './owner-relay'

describe('ownerHardGates', () => {
  it.each([
    ['The old backups were deleted, ok to close?', 'delete'],
    ['Should I remove the branch now?', 'delete'],
    ['Run git reset --hard on the release branch?', 'delete'],
    ['OK to git clean the checkout?', 'delete'],
    ['Revoke the old deploy key?', 'delete'],
    ['Shall I email Bob the summary?', 'send'],
    ['Reply to the customer with the fix?', 'send'],
    ['Publish the release?', 'send'],
    ['Upgrade the plan to the next tier?', 'money'],
    ['Delete the old backups?', 'delete'],
    ['Paste the API key into the config?', 'secret']
  ])('gates %s', (text, gate) => {
    expect(ownerHardGates([text])).toContain(gate)
  })

  it.each([
    'Light or dark design tokens?',
    'Pick a theme for the landing page',
    'The error message says the test timed out; rerun it?',
    'Rename the helper to something shorter?'
  ])('leaves %s alone', (text) => {
    expect(ownerHardGates([text])).toEqual([])
  })
})

describe('relayed answers', () => {
  it('names the quoted message and reads it back', () => {
    const body = relayedAnswerText({
      text: 'Yes, delete them\nall of them',
      relayedBy: 'Concierge',
      quoted: true,
      quote: { session: 'orca-session-1', id: 'item-42' }
    })
    expect(body).toBe(
      "> Yes, delete them\n> all of them\n\n_Relayed from the owner by Concierge: the owner's own words, quoted from message item-42 in chat orca-session-1._"
    )
    expect(readRelayedAnswer(body)).toEqual({
      words: 'Yes, delete them\nall of them',
      by: 'Concierge',
      quote: { session: 'orca-session-1', id: 'item-42' }
    })
  })

  it('reads a plain relay and a quote with no message, and no relay at all', () => {
    expect(
      readRelayedAnswer(relayedAnswerText({ text: 'Dark', relayedBy: 'Concierge', quoted: false }))
    ).toEqual({ words: 'Dark', by: 'Concierge', quote: null })
    expect(
      readRelayedAnswer(relayedAnswerText({ text: 'Yes', relayedBy: 'Concierge', quoted: true }))
    ).toEqual({ words: 'Yes', by: 'Concierge', quote: null })
    expect(readRelayedAnswer('Use the second option')).toBeNull()
  })
})
