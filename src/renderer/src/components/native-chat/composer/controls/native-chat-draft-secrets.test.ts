// BAD-1966: a key in a draft, typed or pasted, or in a long paste saved as a file, is found, and
// Remove takes it out of what is sent. Keys are built at run time so no key-shaped literal is committed.
import { describe, expect, it } from 'vitest'
import { nativeChatPastedTextToken } from '../../../../store/native-chat/drafts/native-chat-pasted-text-reference'
import { nativeChatDraftSecrets, removeNativeChatDraftSecrets } from './native-chat-draft-secrets'

const run = (n: number): string =>
  Array.from({ length: n }, (_, i) => 'aB3dE5gH7jK9mN1pQ2rS4tU6vW8xY0z'[(i * 7) % 31]).join('')
const OPENAI = `sk-proj-${run(48)}`
const GITHUB = `ghp_${run(36)}`
const PASTE = nativeChatPastedTextToken('0b6f1c9e-3d2a-4f5b-8c7d-1e2f3a4b5c6d')
const OTHER_PASTE = nativeChatPastedTextToken('9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d')

describe('a key in the draft (BAD-1966)', () => {
  it('names the keys a draft holds and nothing for a plain one', () => {
    expect(nativeChatDraftSecrets('please refactor the parser')).toBeNull()
    const found = nativeChatDraftSecrets(`use ${OPENAI} and ${GITHUB} and ${OPENAI}`)
    expect(found?.envNames).toEqual(['OPENAI_API_KEY', 'GITHUB_TOKEN'])
  })

  it('Remove takes every key out and keeps the rest of the message', () => {
    const draft = `Deploy with ${OPENAI} please.\nToken: ${GITHUB}`
    const kept = removeNativeChatDraftSecrets(draft)
    expect(kept).toBe('Deploy with  please.\nToken: ')
    expect(nativeChatDraftSecrets(kept)).toBeNull()
  })

  it('flags a long paste saved as a file while it is in the draft, and Remove drops only that paste', () => {
    const flagged = new Set([PASTE])
    const draft = `look at ${PASTE} and ${OTHER_PASTE}`
    expect(nativeChatDraftSecrets(draft, flagged)).toMatchObject({ envNames: [] })
    expect(nativeChatDraftSecrets(`look at ${OTHER_PASTE}`, flagged)).toBeNull()
    expect(removeNativeChatDraftSecrets(draft, flagged)).toBe(`look at  and ${OTHER_PASTE}`)
  })

  it('a dismissal holds for the same keys and not for a new one', () => {
    const first = nativeChatDraftSecrets(`a ${OPENAI}`)!.fingerprint
    expect(nativeChatDraftSecrets(`a ${OPENAI} more words`)!.fingerprint).toBe(first)
    expect(nativeChatDraftSecrets(`a ${OPENAI} ${GITHUB}`)!.fingerprint).not.toBe(first)
  })
})
