// BAD-1966: key shapes in pasted text. Keys are built at run time so no key-shaped literal is committed.
import { describe, expect, it } from 'vitest'
import { findPastedSecrets } from './pasted-secrets'

const run = (alphabet: string, n: number): string =>
  Array.from({ length: n }, (_, i) => alphabet[(i * 7) % alphabet.length]).join('')
const ALNUM = 'aB3dE5gH7jK9mN1pQ2rS4tU6vW8xY0z'
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ234567'

const KEYS = {
  anthropic: `sk-ant-api03-${run(ALNUM, 90)}`,
  openai: `sk-proj-${run(ALNUM, 48)}`,
  github: `ghp_${run(ALNUM, 36)}`,
  'aws-access-key-id': `AKIA${run(UPPER, 16)}`,
  slack: `xoxb-${run(ALNUM, 30)}`,
  'google-api': `AIza${run(ALNUM, 35)}`,
  stripe: `sk_live_${run(ALNUM, 24)}`,
  linear: `lin_api_${run(ALNUM, 40)}`,
  'private-key': `-----BEGIN OPENSSH PRIVATE KEY-----\n${run(ALNUM, 64)}\n-----END OPENSSH PRIVATE KEY-----`
} as const

describe('findPastedSecrets', () => {
  it('finds each known shape with its place and env name, inside a sentence', () => {
    for (const [kind, key] of Object.entries(KEYS)) {
      const text = `use this: ${key} thanks`
      const [found, ...rest] = findPastedSecrets(text)
      expect(rest, kind).toEqual([])
      expect(found?.kind, kind).toBe(kind)
      expect(text.slice(found!.start, found!.end), kind).toBe(key)
    }
    expect(findPastedSecrets(KEYS.anthropic)[0]?.envName).toBe('ANTHROPIC_API_KEY')
  })

  it('finds several keys in order', () => {
    const text = `${KEYS.github}\nOPENAI=${KEYS.openai}`
    expect(findPastedSecrets(text).map((m) => m.kind)).toEqual(['github', 'openai'])
  })

  it('leaves ordinary text, short look-alikes and keys glued to other token characters', () => {
    expect(findPastedSecrets('sk-learn is a library; task-ant-api03 is not a key')).toEqual([])
    expect(findPastedSecrets(`ghp_${run(ALNUM, 10)}`)).toEqual([])
    expect(findPastedSecrets(`x${KEYS['aws-access-key-id']}`)).toEqual([])
    expect(findPastedSecrets(`${KEYS['aws-access-key-id']}Q`)).toEqual([])
    expect(findPastedSecrets('git log --oneline 8f3fa23bdd0 d9af5ccc8b7')).toEqual([])
  })
})
