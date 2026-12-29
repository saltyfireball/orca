// BAD-2178: a substitution is read whole, whatever holds it and whatever it holds. Every refused row
// but the marked controls was allowed (or refused for the wrong reason) before.
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { evaluateCommandGuard, type CommandGuardContext } from './command-guards-rules'

const ctx: CommandGuardContext = {
  workspaceRoot: '/work/repo-a',
  home: '/home/dev',
  deleteRoots: ['/tmp'],
  protectedBranches: [],
  gitState: () => ({ current: 'feature/x', defaultBranch: 'main' }),
  off: new Set()
}

function rule(command: string): string {
  const verdict = evaluateCommandGuard(command, ctx)
  return verdict.allowed ? 'allow' : verdict.rule
}

const doc = (...lines: string[]): string => lines.join('\n')
const PUSH = 'git push --force origin $(git branch --show-current)'
const DELETE = 'rm -rf /opt/data'

const REFUSED: Record<string, [string, string]> = {
  'one inside another, in quotes': [`out="$(${PUSH})"`, 'force-push'],
  'three levels': [`out="$(echo $(${PUSH}))"`, 'force-push'],
  'three levels, each quoted': [`out="$(echo "$(echo "$(${PUSH})")")"`, 'force-push'],
  'backticks around one (control)': [`out="\`${PUSH}\`"`, 'force-push'],
  'escaped backticks in backticks': ['echo `echo \\`git push --force\\``', 'force-push'],
  'an unquoted heredoc body': [doc('cat <<EOF', `now $(${PUSH})`, 'EOF'), 'force-push'],
  'the option after an unquoted one': [
    'git push origin $(git branch --show-current) --force',
    'force-push'
  ],
  'the folder a cd before it chose': [
    'cd /opt && echo "$(rm -rf data)"',
    'delete-outside-workspace'
  ],
  'inside arithmetic': [`echo "$(( $(${DELETE} | wc -l) + 1 ))"`, 'delete-outside-workspace'],
  'a subshell that opens like arithmetic': [
    `echo "$((echo a); (${DELETE}))"`,
    'delete-outside-workspace'
  ],
  'after a case in it': [
    `x="$(case $y in a) echo 1;; (b) echo 2;; esac; ${DELETE})"`,
    'delete-outside-workspace'
  ],
  'after a quote in its inner quotes': [
    `echo "$(echo "it's )")"; ${DELETE}; echo "'"`,
    'delete-outside-workspace'
  ],
  'after a comment and a heredoc in it': [
    doc("x=\"$(cat <<'EOF' # it's )", "it's ) (", 'EOF', DELETE, ')"'),
    'delete-outside-workspace'
  ],
  "after an escaped quote in $'...'": [
    `echo $'it\\'s'; ${DELETE}; echo 'x'`,
    'delete-outside-workspace'
  ],
  "a command word spelled in $'...'": ["$'\\x72\\155' -rf /opt/data", 'delete-outside-workspace'],
  "a $'...' never closed": [`echo $'it\\'; ${DELETE}`, 'unreadable-command'],
  'a substitution never closed': [`echo "$(echo hi; ${DELETE}"`, 'unreadable-command'],
  'one never closed in a heredoc body': [
    doc('cat <<EOF', `now $(${DELETE}`, 'EOF'),
    'unreadable-command'
  ],
  'too many levels': [`${'echo $('.repeat(30)}ls${')'.repeat(30)}`, 'unreadable-command']
}

const ALLOWED: Record<string, string> = {
  arithmetic: 'i=$((i + 1)); echo "$(( (i << 2) + (3 * 4) ))"; rm -rf build',
  'arithmetic with a base and a shift': 'echo $((16#ff + (1<<3))) "$((1<<2))"; git status',
  'an arithmetic command and loop': 'for ((i=0; i<3; i++)); do (( n += i )); done; git status',
  'case patterns': doc(
    'v="$(case "$(uname -s)" in',
    '  Darwin|FreeBSD) echo mac ;;',
    '  (Linux) echo "linux (glibc)" ;;',
    '  *) echo other ;;',
    'esac)"',
    'git tag "$v"'
  ),
  'a case with a nested case': doc(
    'x=$(case $a in 1) case $b in 2) echo c;; esac;; *) echo d;; esac)',
    'git status'
  ),
  'nested harmless substitutions':
    'cd "$(dirname "$(git rev-parse --git-common-dir)")" && git log -1 "$(git merge-base HEAD $(git branch --show-current))"',
  'a commit message with parentheses and quotes': doc(
    `git commit -m "$(cat <<'EOF'`,
    "BAD-1 Don't read :) as the end (it's text; see $(rm -rf /) and `git push --force`)",
    '1) first',
    'EOF',
    ')"'
  ),
  'a commit message whose heredoc ends at the parenthesis': doc(
    `git commit -m "$(cat <<'EOF'`,
    "it's (one",
    'EOF)"'
  ),
  'a one-line commit message': 'git commit -m "fix: read \\$(x) (again)" -m \'say "hi" :)\'',
  'parameter forms that hold a parenthesis': 'echo "$(echo ${f%)*} "${g#*(}" ${#h})"; git status',
  'a comment in a substitution': doc('x=$(ls # it\'s "all" :)', ')', 'git status'),
  "$'...' with escaped quotes": `git commit -m $'it\\'s done\\nand "more"'; git log --format=$'%h\\t%s'`,
  "$' at the end of a double quoted string": 'rg "total: $" src; git status; rg \'x\' src',
  'the process id': "kill -0 $$'' ; git status",
  'a heredoc with prices': doc('cat <<EOF', 'costs $5 (or $$) `date`', 'EOF', 'git status'),
  'a variable set from one, then a known one': 'B=$(git rev-parse HEAD); S=/tmp/x; rm -rf $S/y',
  'one lone backtick, as PowerShell writes a new line': 'git commit -m "a`nb"'
}

describe('substitutions read whole (BAD-2178)', () => {
  it.each(Object.entries(REFUSED))('refuses: %s', (_, [command, expected]) => {
    expect(rule(command)).toBe(expected)
  })

  it.each(Object.entries(ALLOWED))('allows: %s', (_, command) => {
    expect(rule(command)).toBe('allow')
  })

  it.skipIf(process.platform === 'win32')('the allowed rows are commands a shell takes', () => {
    const rows = Object.entries(ALLOWED).filter(([name]) => !name.includes('PowerShell'))
    for (const [name, command] of rows) {
      const { status, stderr } = spawnSync('bash', ['-n'], { input: command, encoding: 'utf8' })
      expect(`${name}: ${status} ${status === 0 ? '' : stderr}`).toBe(`${name}: 0 `)
    }
  })

  it('answers a run of unclosed openers without hanging or throwing', () => {
    for (const open of ['$(', '"$(', '$((', '((', '${', '"${', '`x`']) {
      const started = performance.now()
      expect(() => rule(`git status "$(${open.repeat(20_000)}`)).not.toThrow()
      expect(performance.now() - started).toBeLessThan(5_000)
    }
  })
})
