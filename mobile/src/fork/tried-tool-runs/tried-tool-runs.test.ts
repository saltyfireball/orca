// BAD-2324: the phone's run heading and folded turn line, over the shared count and its real words.
import { describe, expect, it } from 'vitest'
import { nativeChatToolRunSentence } from '#shared/native-chat/tools/native-chat-tool-run-sentence'
import type { NativeChatBlock } from '#shared/native-chat/native-chat-types'
import { nativeChatToolRunWords } from '../../session/native-chat/transcript/tool-results/native-chat-tool-run-words'
import {
  mobileNativeChatTurnSummaries,
  mobileNativeChatTurnSummaryWords
} from '../../session/native-chat/transcript/turn-state/mobile-native-chat-turn-summary'

function call(id: string, name: 'Edit' | 'Bash', declined: boolean): NativeChatBlock[] {
  const input =
    name === 'Edit'
      ? { file_path: `/work/${id}.ts`, old_string: 'a', new_string: 'b' }
      : { command: `make ${id}` }
  return [
    { type: 'tool-call', name, input, callId: id, state: declined ? 'failed' : 'completed' },
    {
      type: 'tool-result',
      output: declined ? 'The user declined this.' : 'ok',
      callId: id,
      ...(declined ? { isError: true } : {})
    }
  ]
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the calls here pass a key, a fallback and values.
const phoneT = ((_key: string, fallback: string, values: Record<string, unknown> = {}) =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name]))) as never

function phoneSentence(blocks: NativeChatBlock[]): string | null {
  return nativeChatToolRunSentence(blocks, {}, nativeChatToolRunWords(phoneT, 'en'))
}

function phoneTurnLine(blocks: NativeChatBlock[]): string {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a summary reads these fields.
  const row = { id: 'row', role: 'assistant', blocks, timestamp: 1, source: 'transcript' } as never
  const summary = mobileNativeChatTurnSummaries([row], ['turn']).get('turn')!
  const { words, failed } = mobileNativeChatTurnSummaryWords(summary, phoneT, 'en')
  return [words, failed].filter(Boolean).join(' | ')
}

describe('declined steps on the phone (BAD-2324)', () => {
  it('heads a run by what was done, or as tried when nothing was', () => {
    expect(phoneSentence(call('a', 'Edit', true))).toBe('Tried to edit 1 file')
    expect(phoneSentence([...call('a', 'Edit', false), ...call('b', 'Edit', true)])).toBe(
      'Edited 1 file'
    )
    expect(phoneSentence(call('a', 'Bash', true))).toBe('Tried to run 1 command')
  })

  it("says the same on the phone's folded turn line", () => {
    expect(phoneTurnLine(call('a', 'Edit', true))).toBe('Tried to edit 1 file | 1 failed')
    expect(phoneTurnLine([...call('a', 'Bash', false), ...call('b', 'Bash', true)])).toBe(
      '1 command | 1 failed'
    )
  })
})
