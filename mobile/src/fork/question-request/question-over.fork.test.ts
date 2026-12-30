// BAD-2261: through the phone's real answer and cancel hooks, a question's keys name the question, an
// answer the host calls late says so, and an older or odd host answers as before.
import { createElement, useRef } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { FORK_ANY_QUESTION } from '../../../../src/shared/fork/question-request'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useMobileNativeChatAnswerSend } from '../../session/native-chat/input/prompts/use-mobile-native-chat-answer-send'
import { useMobileNativeChatCancelAsk } from '../../session/native-chat/input/prompts/use-mobile-native-chat-cancel-ask'

vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: vi.fn() } }))
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

const OVER = 'This question is over. Nothing was sent.'
const REQUEST = '{"id":"toolu_q1","words":"Which folder?"}'
const question = (text: string) => ({
  question: text,
  multiSelect: false,
  options: [{ label: 'One' }, { label: 'Two' }]
})
const PROMPT = { questions: [question('Which folder?'), question('Now?')], forkRequest: REQUEST }
const PICKS = [{ indices: [0] }, { indices: [1] }]

let renderer: ReactTestRenderer | null = null
afterEach(() => act(() => renderer?.unmount()))

function chat(send: (index: number) => unknown) {
  const named: unknown[] = []
  const said: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the two hooks only send requests.
  const client = {
    sendRequest: async (_method: string, params: { requireQuestion?: string }) => {
      named.push(params.requireQuestion)
      return { id: 'x', ok: true, result: { send: send(named.length) }, _meta: { runtimeId: 'r' } }
    }
  } as unknown as RpcClient
  const hooks: {
    answer?: ReturnType<typeof useMobileNativeChatAnswerSend>
    cancel?: ReturnType<typeof useMobileNativeChatCancelAsk>
  } = {}
  function Chat() {
    const args = {
      client,
      enabled: true,
      handleRef: useRef<string | null>(`terminal-${Math.random()}`),
      deviceTokenRef: useRef<string | null>(null),
      agentRef: useRef<string | null>('claude'),
      onSendError: (message: string) => void said.push(message)
    }
    hooks.answer = useMobileNativeChatAnswerSend({ ...args, sessionId: 's', streamIdentity: 'i' })
    hooks.cancel = useMobileNativeChatCancelAsk({ ...args, cancelPending: () => {} })
    return null
  }
  act(() => {
    renderer = create(createElement(Chat))
  })
  return { named, said, hooks }
}

const taken = { handle: 't', accepted: true, bytesWritten: 1 }
const over = { handle: 't', accepted: false, bytesWritten: 0, refusedReason: 'question-over' }

it('sends the question with the first keys only, so the rest still go once it is settled', async () => {
  const { named, said, hooks } = chat(() => taken)
  expect(await hooks.answer!.answerAsk(PROMPT, PICKS)).toBe(true)
  expect(named[0]).toBe(REQUEST)
  expect(named.length).toBeGreaterThan(1)
  expect(new Set(named.slice(1))).toEqual(new Set([FORK_ANY_QUESTION]))
  expect(said).toEqual([])
})

it('stops at the first key and says the question is over, for an answer and for a cancel', async () => {
  const { named, said, hooks } = chat(() => over)
  expect(await hooks.answer!.answerAsk(PROMPT, PICKS)).toBe(false)
  expect(named).toEqual([REQUEST])
  expect(await hooks.cancel!(REQUEST)).toBe(false)
  expect(named).toEqual([REQUEST, REQUEST])
  expect(said).toEqual([OVER, OVER])
})

it('says a later refused key was partly sent, never that nothing was sent', async () => {
  const { said, hooks } = chat((index) => (index === 1 ? taken : over))
  expect(await hooks.answer!.answerAsk(PROMPT, PICKS)).toBe(false)
  expect(said).toHaveLength(1)
  expect(said[0]).toContain('partly sent')
})

it.each([
  [{ ...over, refusedReason: undefined }],
  [{ ...over, refusedReason: 7 }],
  [{ ...over, refusedReason: { a: 1 } }]
])('says only that nothing was sent for a refusal with an odd or no reason', async (send) => {
  const { said, hooks } = chat(() => send)
  expect(await hooks.answer!.answerAsk(PROMPT, PICKS)).toBe(false)
  expect(said).toEqual(['Answer not sent'])
})
