// BAD-2098: the folders a chat's shell calls made commits in, from the calls' own words.
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { commitDirsOf } from './run-chat-commit-dirs'

const call = (input: unknown, name = 'Bash', head = ''): { body: AgentJournalToolCallItem } => ({
  body: {
    kind: 'tool-call',
    name,
    input,
    state: 'completed',
    output: { head, byteLength: head.length, digest: '', truncated: false }
  }
})
const sh = (command: string, head = '') => call({ command }, 'Bash', head)
const found = (start: string | null, ...calls: ReturnType<typeof call>[]) => {
  const { dirs, unknown } = commitDirsOf(calls, start)
  return { dirs: [...dirs], unknown }
}

describe('commitDirsOf', () => {
  it.each([
    [
      'the shell stays where the last call left it',
      [sh('cd wt'), sh('git commit -m x')],
      '/home/bot/wt'
    ],
    [
      'a quoted folder with a space',
      [sh('cd "/w/my fix" 2>/dev/null && git commit -m x')],
      '/w/my fix'
    ],
    [
      'the home folder',
      [sh('cd ~/wt && GIT_EDITOR=true git rebase --continue')],
      join(homedir(), 'wt')
    ],
    [
      'git -C from the current folder',
      [sh('git -c user.name=a -C ../wt cherry-pick abc')],
      '/home/wt'
    ],
    ["a subshell's cd ends with it", [sh('(cd /w/a && ls)'), sh('git commit -m x')], '/home/bot'],
    [
      'a shell put back',
      [sh('cd /w/a', 'Shell cwd was reset to /home/bot'), sh('git commit -m x')],
      '/home/bot'
    ],
    [
      "a call's own folder",
      [call({ cmd: 'git commit -m x', workdir: '/w/a' }, 'exec_command')],
      '/w/a'
    ]
  ])('reads %s', (_name, calls, dir) => {
    expect(found('/home/bot', ...calls)).toEqual({ dirs: [resolve(dir)], unknown: false })
  })

  it('names no folder for text, a read or a plain pull', () => {
    const calls = [
      sh('cd /w/a && git pull && git log && echo "git commit"'),
      sh("cat > notes.md <<'EOF'\ngit commit -m x\nEOF")
    ]
    expect(found('/home/bot', ...calls)).toEqual({ dirs: [], unknown: false })
  })

  it('says it cannot tell when the folder of a commit is not in the words', () => {
    expect(found('/home/bot', sh('cd "$WT" && git commit -m x'))).toEqual({
      dirs: [],
      unknown: true
    })
    expect(found(null, sh('cd wt && git commit -m x'))).toEqual({ dirs: [], unknown: true })
  })
})
