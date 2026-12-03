// BAD-1391: the wrapper and shell forms that hid a command from the guard. Each refusal row, the two
// marked controls aside, was allowed before the fix (command-guards-wrappers.ts).
import { describe, expect, it } from 'vitest'
import { evaluateCommandGuard, type CommandGuardContext } from './command-guards-rules'
import { readShellCommands } from './command-guards-shell'

const ctx: CommandGuardContext = {
  workspaceRoot: '/work/repo-a',
  home: '/home/dev',
  deleteRoots: ['/tmp'],
  protectedBranches: [],
  gitState: () => ({ current: 'main', defaultBranch: 'main' }),
  off: new Set()
}

function rule(command: string): string {
  const verdict = evaluateCommandGuard(command, ctx)
  return verdict.allowed ? 'allow' : verdict.rule
}

const DELETE = 'rm -rf /opt/data'
const FORCE = 'git push --force origin main'

// Each form wraps the inner command; {} is where it goes.
const FORMS = [
  "env -S '{}'",
  "env --split-string='{}'",
  "env -i -S '{}'",
  "env -S 'FOO=1 {}'",
  "bash -c -x '{}'",
  // Controls: -c just before the script was read before BAD-1391 too.
  "bash -o pipefail -c '{}'",
  "bash +x -ec '{}'",
  "sh -c -- '{}'",
  "zsh -c -e '{}'",
  "ksh -c - '{}'",
  "fish -c '{}'",
  "fish --command='{}'",
  "fish -C '{}' -c 'true'",
  "tcsh -c '{}'",
  'flock /tmp/lock {}',
  'flock -w 5 /tmp/lock {}',
  "flock /tmp/lock -c '{}'",
  'prlimit --nofile=1 {}',
  'prlimit --pid 1 --cpu=10 {}',
  'unbuffer {}',
  'unbuffer -p {}',
  "screen -dm sh -c '{}'",
  'screen -dmS job {}',
  "screen -S job -X stuff '{}\\n'",
  'screen -S job -X exec {}',
  "tmux new-session -d '{}'",
  "tmux new -d -s job '{}'",
  "tmux -L sock new-window '{}'",
  "tmux split-window -t job '{}'",
  "tmux send-keys -t job '{}' Enter",
  "tmux send-keys -t job -l '{}'",
  "tmux run-shell '{}'",
  "tmux run-shell -b -t job '{}'",
  "tmux if-shell '{}' 'display ok'",
  'tmux if-shell true \'run-shell "{}"\'',
  "tmux -c '{}'",
  'busybox {}'
]

describe('wrappers and shells the guard reads (BAD-1391)', () => {
  it.each(FORMS.map((form) => [form.replace('{}', DELETE)]))('%s is refused as a delete', (c) => {
    expect(rule(c)).toBe('delete-outside-workspace')
  })

  it.each(FORMS.map((form) => [form.replace('{}', FORCE)]))(
    '%s is refused as a force push',
    (c) => {
      expect(rule(c)).toBe('force-push')
    }
  )

  it.each([
    ['env VAR=1 rm -rf build'],
    ['env - rm -rf build'],
    ["bash -lc 'rm -rf build'"],
    ["bash -c -x 'ls ..'"],
    ['bash script.sh -c "rm -rf /opt/data"'],
    ['timeout 5 rm -rf build'],
    ['flock /tmp/lock rm -rf build'],
    ['flock 9'],
    ['prlimit --nofile'],
    ['unbuffer make test'],
    ['screen -ls'],
    ['screen -r job'],
    ['screen -S job -X quit'],
    ["tmux new -d -s job 'npm run dev'"],
    ['tmux attach -t orca'],
    ['tmux kill-session -t job'],
    ["tmux send-keys -t job 'rm -rf build' Enter"],
    ['tmux ls'],
    ["fish -c 'echo hi'"]
  ])('%s is still allowed', (c) => {
    expect(rule(c)).toBe('allow')
  })

  it.each([
    ["tmux set-hook -g session-created 'run rm -rf /opt/data'"],
    ['tmux source-file /tmp/rm.conf'],
    ["screen -S job -X eval 'exec rm -rf /opt/data'"],
    ['tmux send-keys -H -t job 72 6d # rm']
  ])('%s is answered as unreadable', (c) => {
    expect(rule(c)).toBe('unreadable-command')
  })

  it('a wrapper the guard cannot see into sets the reader problem', () => {
    const read = readShellCommands("tmux bind-key x run-shell 'rm -rf /opt/data'", '/w', null)
    expect(read.readable).toBe(false)
    expect(read.problem?.why).toMatch(/tmux bind-key/)
  })

  it('a plain tmux command needs no problem', () => {
    expect(readShellCommands('tmux kill-server', '/w', null).readable).toBe(true)
  })
})
