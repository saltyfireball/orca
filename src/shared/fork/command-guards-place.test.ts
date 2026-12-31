// BAD-2252: the folder a command runs in after pushd, popd, `cd -`, a subshell, env -C and sudo -D.
// Each refused row, the marked controls aside, was allowed before, or refused on a wrong ground.
import { describe, expect, it } from 'vitest'
import { evaluateCommandGuard, type CommandGuardContext } from './command-guards-rules'

const ROOT = '/work/repo-a'

/** `/work/repo-a` is on a feature branch, `/work/repo-m` on main. */
const ctx = (over: Partial<CommandGuardContext> = {}): CommandGuardContext => ({
  workspaceRoot: ROOT,
  home: '/home/dev',
  deleteRoots: ['/tmp'],
  protectedBranches: [],
  gitState: (dir) => ({
    current: dir.startsWith('/work/repo-m') ? 'main' : dir.startsWith(ROOT) ? 'feature/x' : null,
    defaultBranch: 'main'
  }),
  off: new Set(),
  ...over
})
const verdict = (command: string, over?: Partial<CommandGuardContext>) =>
  evaluateCommandGuard(command, ctx(over))
const rule = (command: string, over?: Partial<CommandGuardContext>): string => {
  const found = verdict(command, over)
  return found.allowed ? 'allow' : found.rule
}

describe('deletes after the folder moved', () => {
  it.each([
    'pushd +1 && rm -rf x',
    'pushd -1 && rm -rf x',
    'cd +1 && rm -rf x',
    'cd -2 && rm -rf x',
    'pushd && rm -rf x',
    'popd && rm -rf x',
    'pushd sub && popd && popd && rm -rf x',
    'pushd sub && pushd +1 && popd && rm -rf x',
    'cd ~- && rm -rf x',
    'cd ~other && rm -rf x',
    'cd - && rm -rf x', // control: it was read as a cd to the home folder
    '(cd sub && ls); rm -rf ../x',
    '(cd sub && make) && rm -rf ../x',
    '(cd sub; (cd deep; ls); rm -rf ../../x)',
    '(cd sub && make) | tee log; rm -rf ../x',
    'diff <(cd sub && ls) <(ls); rm -rf ../x',
    'pushd sub && ls && popd && rm -rf ../x',
    '(case $1 in a) cd sub;; b) ls;; esac); rm -rf ../x',
    'env -C /other rm -rf y',
    'env -C sub rm -rf ../../y',
    'env --chdir=/other rm -rf y',
    'env -C "$X" rm -rf y',
    "env -C /other -S 'rm -rf y'",
    'sudo -D /other rm -rf y',
    'sudo --chdir /other rm -rf y',
    'sudo -D /other env -C sub rm -rf y',
    "env -C /other bash -c 'rm -rf y'"
  ])('%s is refused', (command) => {
    expect(rule(command)).toBe('delete-outside-workspace')
  })

  it.each([
    '(cd sub && rm -rf build)',
    'cd sub && rm -rf build',
    'cd sub && rm -rf ../dist',
    '(cd sub && rm -rf ../dist)',
    '(cd /opt/tool && ls); rm -rf build',
    '(cd "$X" && make); rm -rf build',
    'for d in a b; do (cd "$d" && make); done; rm -rf build',
    '(cd a && (cd b && rm -rf ../../dist) && rm -rf ../dist); rm -rf dist',
    '(cd sub; case $1 in a) rm -rf ../dist;; (b) rm -rf ../out;; esac; rm -rf ../dist)',
    '(cd sub; case $1 in\n a)\n ls;;\n b) rm -rf ../dist;;\n esac)',
    'f() { ls; }; cd sub; f; rm -rf ../dist',
    'a=(one two); cd sub; rm -rf ../dist',
    'cd sub; (( i = 1 )); rm -rf ../dist',
    'pushd sub && make && popd && rm -rf build',
    'pushd sub > /dev/null; make; popd > /dev/null; rm -rf dist',
    'cd $HOME/tool; ls; cd /work/repo-a; rm -rf build',
    'cd "$PWD" && rm -rf build',
    'env -C sub rm -rf build',
    'env -C sub rm -rf ../dist',
    'sudo -D /work/repo-a/sub rm -rf build',
    'env -C /other make',
    'cd - && ls && cat x && npm test'
  ])('%s is allowed', (command) => {
    expect(rule(command)).toBe('allow')
  })
})

// BAD-2302: a `cd` in a pipe or in a list sent to the background ends there. Each refused row, the
// controls aside, was allowed before.
describe('a cd beside the shell', () => {
  it.each([
    'cd sub && make & rm -rf ../x',
    'cd sub && make &\nrm -rf ../x',
    'cd sub && make > log 2>&1 & rm -rf ../x',
    'cd sub && make &> log & rm -rf ../x',
    'cd sub & rm -rf ../x',
    'cd sub && (make) & rm -rf ../x',
    'cd sub && (make; (ls)) & rm -rf ../x',
    '(cd sub && make &\n rm -rf ../x)',
    'cd sub | cat; rm -rf ../x',
    'cd sub |& cat; rm -rf ../x',
    'ls && cd sub | cat; rm -rf ../x',
    '{ cd sub; make; } | tee log; rm -rf ../x',
    '{ cd sub; make; } & rm -rf ../x',
    'for d in a b; do cd sub; make; done | cat; rm -rf ../x',
    'if true; then cd sub; fi & rm -rf ../x',
    'case $1 in a) cd sub;; esac & rm -rf ../x',
    '( (cd sub) & cd sub & ); rm -rf ../x', // control
    // bash runs the last part beside itself, zsh in the shell: the folder may be either.
    'ls | cd sub; rm -rf ../x',
    'ls | while read -r d; do cd sub; done; rm -rf x',
    'cd sub && make; rm -rf ../../x' // control
  ])('%j is refused', (command) => {
    expect(rule(command)).toBe('delete-outside-workspace')
  })

  it.each([
    'cd sub && make & rm -rf build',
    'cd sub && make 2>&1 && rm -rf ../dist',
    'cd sub && make >&2 && rm -rf ../dist',
    'cd sub && make &> log && rm -rf ../dist',
    'cd sub 2>&1 && rm -rf ../dist',
    'cd sub && make 2>&1 | tee log && rm -rf ../dist',
    'cd sub && ls | head; rm -rf ../dist',
    'cd sub; make & rm -rf ../dist',
    'cd sub; (make) & rm -rf ../dist',
    'cd sub; (make) | tee log; rm -rf ../dist',
    'cd sub &&\n  (ls) |\n  cat\nrm -rf ../dist',
    'cd /opt/tool && make & rm -rf build',
    'cd sub && { ls; make; } | cat; rm -rf ../dist',
    'cd sub && rm -rf ../dist & wait',
    'cd sub | rm -rf build',
    'for d in a b; do echo $d; done | cat; cd sub; rm -rf ../dist',
    'if cd sub; then make; fi; rm -rf ../dist',
    'ls | while read -r d; do cd sub; make; cd ..; done; rm -rf dist',
    'ls | while read -r d; do (cd "$d" && make); done; rm -rf dist',
    'a=(\n one\n two\n); cd sub; rm -rf ../dist',
    'cd sub; f() {\n ls &\n}\nf; rm -rf ../dist',
    'cd sub; (\n ls\n) & rm -rf ../dist',
    'cat <<EOF | tee log\ncd /x &\nEOF\nrm -rf dist'
  ])('%j is allowed', (command) => {
    expect(rule(command)).toBe('allow')
  })
})

describe('history rules with an unknown folder', () => {
  it.each([
    'cd - && git reset --hard',
    'cd "$X" && git reset --hard HEAD~1',
    'cd "$X" && git rebase main',
    'cd "$X" && git commit --amend --no-edit',
    'pushd +1; git reset --hard',
    'popd && git rebase main',
    'git -C "$X" reset --hard',
    'env -C "$X" git reset --hard'
  ])('%s is refused, and says the folder is not known', (command) => {
    expect(verdict(command)).toMatchObject({
      allowed: false,
      rule: 'default-branch-rewrite',
      reason: expect.stringContaining('cannot tell which folder')
    })
  })

  it.each([
    'cd - && git status && git log --oneline && git diff',
    'cd "$X" && git add -A && git commit -m "fix: x"',
    'cd "$X" && git push -u origin feature/x',
    'cd "$X" && git reset HEAD~1',
    'cd "$X" && git pull --rebase',
    'cd "$X" && git rebase --help',
    'cd sub && git rebase main && git reset --hard',
    '(cd "$X" && ls); git commit --amend --no-edit',
    'pushd sub && ls && popd && git rebase main',
    'cd "$(git rev-parse --show-toplevel)" && git commit --amend --no-edit',
    'cd `git rev-parse --show-toplevel` && git reset --hard',
    'git -C "$(git rev-parse --show-toplevel 2>/dev/null)" rebase main',
    'docker run --rm -v "$PWD":/src tool git reset --hard'
  ])('%s is allowed', (command) => {
    expect(rule(command)).toBe('allow')
  })

  it('keeps the branch of the checkout for a cd to its top folder', () => {
    const top = 'cd "$(git rev-parse --show-toplevel)" &&'
    expect(rule(`cd /work/repo-m && ${top} git reset --hard`)).toBe('default-branch-rewrite')
    expect(rule(`${top} rm -rf build`)).toBe('delete-outside-workspace')
    expect(rule('env -C /work/repo-m git commit --amend')).toBe('default-branch-rewrite')
  })
})

describe('the folder the command starts in', () => {
  it('is the one the agent is in, when the hook names it', () => {
    expect(rule('rm -rf ../dist', { startFolder: `${ROOT}/sub` })).toBe('allow')
    expect(rule('rm -rf x', { startFolder: '/opt/data' })).toBe('delete-outside-workspace')
    expect(rule('git reset --hard', { startFolder: '/work/repo-m' })).toBe('default-branch-rewrite')
  })
})
