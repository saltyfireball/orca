import { afterEach, describe, expect, it } from 'vitest'
import { nativeChatToolRunSentence as desktopSentence } from '@/components/native-chat/tools/runs/native-chat-tool-run-label'
import { i18n } from '@/i18n/i18n'
import { SUPPORTED_UI_LOCALES } from '#shared/i18n/ui-locale'
import type { NativeChatBlock } from '#shared/native-chat/native-chat-types'
import { forkTriedToolRunWords } from '#shared/native-chat/tools/fork-tried-tool-run-words'

type End = 'done' | 'declined' | 'stopped' | { exit: number } | { exitLine: number }

function call(id: string, name: 'Edit' | 'Bash', end: End): NativeChatBlock[] {
  const input =
    name === 'Edit'
      ? { file_path: `/work/${id}.ts`, old_string: 'a', new_string: 'b' }
      : { command: `make ${id}` }
  const failed = end !== 'done'
  const output =
    typeof end === 'object' && 'exitLine' in end
      ? `Exit code ${end.exitLine}\nno such target`
      : failed
        ? 'The user declined this.'
        : 'ok'
  return [
    {
      type: 'tool-call',
      name,
      input,
      callId: id,
      state: failed ? 'failed' : 'completed',
      ...(end === 'stopped' ? { endedAs: 'interrupted' as const } : {}),
      ...(typeof end === 'object' && 'exit' in end ? { exitCode: end.exit } : {})
    },
    { type: 'tool-result', output, callId: id, ...(failed ? { isError: true } : {}) }
  ]
}

afterEach(() => i18n.changeLanguage('en'))

describe('a run whose calls were declined, stopped or failed (BAD-2324)', () => {
  it.each([
    ['a declined edit', [call('a', 'Edit', 'declined')], 'Tried to edit 1 file'],
    ['a stopped edit', [call('a', 'Edit', 'stopped')], 'Tried to edit 1 file'],
    ['a finished edit', [call('a', 'Edit', 'done')], 'Edited 1 file'],
    [
      'two edits, one declined',
      [call('a', 'Edit', 'done'), call('b', 'Edit', 'declined')],
      'Edited 1 file'
    ],
    [
      'declined commands',
      [call('a', 'Bash', 'declined'), call('b', 'Bash', { exit: -1 })],
      'Tried to run 2 commands'
    ],
    ['a command that ran and failed', [call('a', 'Bash', { exit: 1 })], 'Ran 1 command'],
    ['its exit code only in the output', [call('a', 'Bash', { exitLine: 2 })], 'Ran 1 command'],
    [
      'a declined edit beside a command',
      [call('a', 'Bash', 'done'), call('b', 'Edit', 'declined')],
      'Ran 1 command and tried to edit 1 file'
    ]
  ])('heads %s', (_name, calls, heading) => {
    const blocks = calls.flat()
    expect(desktopSentence(blocks)).toBe(heading)
  })

  it('keeps the live wording while the run works', () => {
    expect(desktopSentence(call('a', 'Edit', 'declined'), { live: true })).toBe('Editing 1 file')
  })

  it('has words of its own in every language, for the desktop and the phone', async () => {
    const declined = call('a', 'Edit', 'declined')
    const seen = new Set<string>()
    for (const locale of SUPPORTED_UI_LOCALES) {
      await i18n.changeLanguage(locale)
      const heading = desktopSentence(declined)!
      expect(heading).toBe(forkTriedToolRunWords('fileChange', 1, locale))
      expect(heading).toContain('1')
      seen.add(heading)
    }
    expect(seen.size).toBe(SUPPORTED_UI_LOCALES.length)
    expect(forkTriedToolRunWords('fileChange', 1, 'zh-Hans')).toBe('尝试编辑 1 个文件')
    expect(forkTriedToolRunWords('fileChange', 1, 'zh-TW-u-hc-h23')).toBe('嘗試編輯 1 個檔案')
    expect([1, 3, 5, 12, 21].map((n) => forkTriedToolRunWords('fileChange', n, 'ru'))).toEqual([
      'Попытка изменить 1 файл',
      'Попытка изменить 3 файла',
      'Попытка изменить 5 файлов',
      'Попытка изменить 12 файлов',
      'Попытка изменить 21 файл'
    ])
  })
})
