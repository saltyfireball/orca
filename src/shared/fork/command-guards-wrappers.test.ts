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

// BAD-1442: the reader's two limits answered nothing, and a wrapper option that takes a value hid
// the command behind it (the value became the command name). Every refusal row here was allowed
// before the fix.
const VALUE_FORMS: [string, string][] = [
  ['exec -a NAME {}', 'exec -aNAME {}'],
  ['caffeinate -t 60 {}', 'caffeinate -i -w 42 {}'],
  ['stdbuf -o L {}', 'stdbuf --output=L {}'],
  ['time -o /tmp/t.txt {}', 'time --output=/tmp/t.txt {}'],
  ['time -f %e {}', 'time --format=%e {}'],
  ['sudo --user NAME {}', 'sudo --user=NAME {}'],
  ['sudo --chdir /srv -u NAME {}', 'sudo --chdir=/srv {}'],
  ['timeout --kill-after 5 10 {}', 'timeout --kill-after=5 10 {}'],
  ['timeout --signal KILL 10 {}', 'timeout --signal=KILL 10 {}'],
  ['nice --adjustment 5 {}', 'nice --adjustment=5 {}'],
  ['ionice --class 2 --classdata 7 {}', 'ionice --class=2 {}'],
  ['nohup -- {}', 'xargs --max-args 1 {}']
]

describe('wrapper options that take a value (BAD-1442)', () => {
  it.each(VALUE_FORMS.flat().map((form) => [form.replace('{}', DELETE)]))(
    '%s is refused as a delete',
    (c) => {
      expect(rule(c)).toBe('delete-outside-workspace')
    }
  )

  it.each([
    ['sudo --frobnicate NAME rm -rf /opt/data'],
    ['timeout --wait-for 5 10 rm -rf /opt/data'],
    ['exec -z NAME rm -rf /opt/data'],
    ['nohup --later rm -rf /opt/data'],
    ['nice --priority 5 rm -rf /opt/data']
  ])('%s, an option the reader does not know, is answered as unreadable', (c) => {
    expect(rule(c)).toBe('unreadable-command')
  })

  it('an unknown wrapper option names itself in the problem', () => {
    const read = readShellCommands('stdbuf --mystery X ls', '/w', null)
    expect(read.readable).toBe(false)
    expect(read.problem?.why).toMatch(/stdbuf.*--mystery/)
  })

  it.each([
    ['sudo -u NAME ls'],
    ['sudo -u NAME rm -rf build'],
    ['timeout 5 npm test'],
    ['timeout -k 5 10 npm test'],
    ['nice -n 5 make'],
    ['nice -5 make'],
    ['ionice -c 3 make'],
    ['exec make'],
    ['command -v git'],
    ['time -p make'],
    ['stdbuf -oL make test'],
    ['caffeinate -dims npm test'],
    ['setsid -f make'],
    ['sudo -E -H make install'],
    ['find . -name x | xargs -0 -n 1 -I{} echo {}'],
    ['nohup npm run dev'],
    ['sudo --help']
  ])('%s is still allowed', (c) => {
    expect(rule(c)).toBe('allow')
  })
})

describe('the reader limits fail closed (BAD-1442)', () => {
  it('a command behind more than 12 wrappers is unreadable', () => {
    expect(rule(`${'nohup '.repeat(13)}${DELETE}`)).toBe('unreadable-command')
    expect(rule(`${'command '.repeat(20)}${DELETE}`)).toBe('unreadable-command')
    expect(rule(`${'nohup '.repeat(12)}ls`)).toBe('allow')
    const read = readShellCommands(`${'nohup '.repeat(13)}${DELETE}`, '/w', null)
    expect(read.problem?.why).toMatch(/wrappers/)
  })

  it('twelve wrappers are still read through', () => {
    expect(rule(`${'nohup '.repeat(11)}${DELETE}`)).toBe('delete-outside-workspace')
    expect(rule(`sudo -u NAME timeout 5 nice -n 5 ${DELETE}`)).toBe('delete-outside-workspace')
  })

  it('a call with more commands than the limit is unreadable as a whole', () => {
    expect(rule(`${'true; '.repeat(201)}${DELETE}`)).toBe('unreadable-command')
    expect(rule(`${'true; '.repeat(201)}rm -rf build`)).toBe('unreadable-command')
    const nested = `bash -c '${'true; '.repeat(201)}' ; ${DELETE}`
    expect(rule(nested)).toBe('unreadable-command')
    expect(readShellCommands(`${'true; '.repeat(201)}ls`, '/w', null).problem?.why).toMatch(
      /200 commands/
    )
  })

  it('a call at the limit is still read', () => {
    expect(rule(`${'true; '.repeat(150)}ls`)).toBe('allow')
    expect(rule(`${'true; '.repeat(150)}${DELETE}`)).toBe('delete-outside-workspace')
  })
})

// BAD-1480: env, flock and prlimit read by their option tables, and an unread command refused
// whatever its verb looks like. Each refusal row was allowed before the fix.
describe('env, flock and prlimit options, and verbs the raw text hides (BAD-1480)', () => {
  it.each([
    [`env --argv0 x ${DELETE}`, 'delete-outside-workspace'],
    [`env -a x ${DELETE}`, 'delete-outside-workspace'],
    [`env -a x ${FORCE}`, 'force-push'],
    [`env --argv0=x ${FORCE}`, 'force-push'],
    [`env -C /tmp -a x ${DELETE}`, 'delete-outside-workspace'],
    [`flock -w 5 /tmp/lock ${DELETE}`, 'delete-outside-workspace'],
    [`flock -E 3 /tmp/lock -c '${DELETE}'`, 'delete-outside-workspace'],
    [`prlimit --nofile=1024 ${DELETE}`, 'delete-outside-workspace'],
    [`prlimit -n1024 ${FORCE}`, 'force-push'],
    [`prlimit -p 1 -o RESOURCE ${DELETE}`, 'delete-outside-workspace']
  ])('%s is read through to %s', (command, expected) => {
    expect(rule(command)).toBe(expected)
  })

  it.each([
    'env --frobnicate ls',
    'env -Z ls',
    'flock -Z /tmp/lock ls',
    'flock --frobnicate /tmp/lock ls',
    'prlimit -Z ls',
    'prlimit --frobnicate ls'
  ])('%s, an option the table does not know, is unread and refused', (command) => {
    expect(rule(command)).toBe('unreadable-command')
  })

  it('refuses an unread command whose verb the shell assembles from quoted pieces', () => {
    expect(rule(`${'nohup '.repeat(13)}'r'm -rf /opt/data`)).toBe('unreadable-command')
    expect(rule(`${'nohup '.repeat(13)}ls`)).toBe('unreadable-command')
    // A quote left open elsewhere: a command word a variable or a substitution builds is refused.
    expect(rule(`"$CMD" /opt/data; echo "oops`)).toBe('unreadable-command')
    expect(rule(`$(printf r)m -rf /opt/data; echo "oops`)).toBe('unreadable-command')
    // BAD-2282: these two are read, and meet the delete rule.
    expect(rule(`X=r; \${X}m -rf /opt/data; echo "oops`)).toBe('delete-outside-workspace')
    expect(rule(`"$CMD" -rf /opt/data; echo "oops`)).toBe('delete-outside-workspace')
    // The reader takes the quotes out of a word it reads, so this one meets the delete rule.
    expect(rule(`'r'm -rf /opt/data; echo "oops`)).toBe('delete-outside-workspace')
  })

  it('keeps commands it reads, and a quote slip with no watched verb, allowed', () => {
    expect(rule(`${'nohup '.repeat(12)}ls`)).toBe('allow')
    expect(rule('env -i PATH=/usr/bin ls')).toBe('allow')
    expect(rule('env -u HOME -C /tmp ls')).toBe('allow')
    expect(rule('flock -n /tmp/lock make build')).toBe('allow')
    expect(rule('prlimit --as=1000000 node build.js')).toBe('allow')
    expect(rule('screen -S job -X quit')).toBe('allow')
    expect(rule('echo "it is done')).toBe('allow')
  })
})

// BAD-1578: command runners the reader took as the command itself, so the rules never saw what they
// run. Each refusal row was allowed before the fix.
describe('command runners (BAD-1578)', () => {
  const RUNNER_FORMS = [
    'taskset -c 0 {}',
    'taskset 0x3 {}',
    'taskset --cpu-list 0-3 {}',
    'chrt 10 {}',
    'chrt -f 50 {}',
    'chrt --sched-runtime 5 -d 0 {}',
    'chrt -b {}',
    'numactl -N 0 -m 0 {}',
    'numactl --interleave=all {}',
    'numactl -l {}',
    'setpriv --reuid 1000 --regid 1000 --clear-groups {}',
    'setpriv --no-new-privs {}',
    'strace -f -o /tmp/trace.txt {}',
    'strace -e trace=file {}',
    'ltrace -o /tmp/l.txt {}',
    'systemd-run --user --scope {}',
    'systemd-run -p MemoryMax=1G --wait {}',
    'systemd-run --unit job -E A=1 {}',
    "watch -n 5 '{}'",
    'watch -n 5 {}',
    'watch -x {}',
    "script -q -c '{}' /dev/null",
    "script /tmp/out.log -c '{}'",
    'script -q /dev/null {}',
    'script -q /tmp/out.log -- {}',
    "parallel -j 4 '{}' ::: a",
    'parallel ::: "{}"',
    'arch -arm64 {}',
    'arch -x86_64 -e A=1 {}',
    'arch -arch arm64 -c {}',
    'gtimeout 5 {}',
    'genv -i {}',
    'gnice -n 5 {}',
    'gstdbuf -oL {}',
    'sudo taskset -c 0 nice -n 5 {}'
  ]

  it.each(RUNNER_FORMS.map((form) => [form.replace('{}', DELETE)]))(
    '%s is refused as a delete',
    (c) => {
      expect(rule(c)).toBe('delete-outside-workspace')
    }
  )

  it.each(RUNNER_FORMS.map((form) => [form.replace('{}', FORCE)]))(
    '%s is refused as a force push',
    (c) => {
      expect(rule(c)).toBe('force-push')
    }
  )

  it.each([
    ["strace -o '|rm -rf /opt/data' ls", 'delete-outside-workspace'],
    ["strace -o '!git push --force origin main' ls", 'force-push'],
    ['parallel rm -rf ::: /opt/data', 'delete-outside-workspace'],
    ['parallel rm -rf {} ::: /opt/data', 'delete-outside-workspace'],
    ['echo /opt/data | parallel rm -rf', 'delete-outside-workspace'],
    ['parallel --arg-file paths.txt rm -rf ::: build', 'delete-outside-workspace'],
    ['parallel -a paths.txt rm -rf ::: build', 'delete-outside-workspace'],
    ['echo /opt/data | gxargs rm -rf', 'delete-outside-workspace']
  ])('%s is read through to %s', (command, expected) => {
    expect(rule(command)).toBe(expected)
  })

  it.each([
    'taskset --frobnicate 0 rm -rf /opt/data',
    'chrt -Z 10 rm -rf /opt/data',
    'numactl --frobnicate rm -rf /opt/data',
    'setpriv --frobnicate rm -rf /opt/data',
    'strace --frobnicate rm -rf /opt/data',
    'ltrace -Z rm -rf /opt/data',
    'systemd-run --frobnicate rm -rf /opt/data',
    'watch --frobnicate rm -rf /opt/data',
    'script --frobnicate -c "rm -rf /opt/data"',
    'parallel --frobnicate rm -rf ::: /opt/data',
    'arch -frobnicate rm -rf /opt/data',
    'gtimeout --frobnicate 5 rm -rf /opt/data',
    "echo 'rm -rf /opt/data' | parallel"
  ])('%s, an option or form the reader does not know, is unread and refused', (command) => {
    expect(rule(command)).toBe('unreadable-command')
  })

  it.each([
    ['taskset -c 0 make'],
    ['taskset -p 1234'],
    ['taskset -c 0 rm -rf build'],
    ['chrt -p 1234'],
    ['chrt -i 0 make'],
    ['numactl --hardware'],
    ['numactl -N 0 make test'],
    ['setpriv --dump'],
    ['strace -f ls'],
    ['strace -c -p 1234'],
    ['ltrace -c ls'],
    ['systemd-run --user --scope make'],
    ['watch -n 5 git status'],
    ["watch -d 'ls -l'"],
    ['script -q /dev/null'],
    ["script -q -c 'make test' /dev/null"],
    ['parallel -j 4 gzip ::: a.log b.log'],
    ['find . -name "*.log" | parallel gzip'],
    ['arch'],
    ['arch -arm64 make'],
    ['gtimeout 5 npm test'],
    ['genv -i PATH=/usr/bin ls']
  ])('%s is still allowed', (c) => {
    expect(rule(c)).toBe('allow')
  })
})

// BAD-1622: Homebrew's g-prefixed GNU tools, the namespace and user runners and the package runners
// were read as commands of their own name, so the delete and file rules never matched. Each refusal
// row was allowed before the fix, except the wrapper rows BAD-1578 already read (gtimeout, genv,
// gnice, gstdbuf), here so each g-prefixed name has a row.
describe('g-prefixed tools, namespace runners and package runners (BAD-1622)', () => {
  it.each([
    ['gnohup {}'],
    ['gtime -p {}'],
    ['gtimeout 5 {}'],
    ['genv -i {}'],
    ['gnice -n 5 {}'],
    ['gstdbuf -oL {}'],
    ['gchroot / {}'],
    ['unshare -r {}'],
    ['unshare --map-root-user --mount --fork {}'],
    ['unshare --mount=/tmp/ns -U {}'],
    ['nsenter -t 1 -n {}'],
    ['nsenter --target=1 --net -S 0 {}'],
    ['runuser -u builder {}'],
    ["runuser -u builder -c '{}'"],
    ["runuser builder -c '{}'"],
    ["sg staff '{}'"],
    ["sg staff -c '{}'"],
    ['chroot / {}'],
    ['chroot --userspec=1000:1000 / {}'],
    ['sandbox-exec -n no-network {}'],
    ["sandbox-exec -p '(version 1)' -D A=1 {}"],
    ['npx --yes -p tool {}'],
    ["npx -c '{}'"],
    ['npm exec -- {}'],
    ["pnpm exec -c '{}'"],
    ['pnpm exec {}'],
    ['bun x {}']
  ])('%s is read through to the command', (form) => {
    expect(rule(form.replace('{}', DELETE))).toBe('delete-outside-workspace')
    expect(rule(form.replace('{}', FORCE))).toBe('force-push')
  })

  it.each([
    ['grm -rf /opt/data'],
    ['grmdir /opt/data'],
    ['gunlink /opt/data/file'],
    ['gshred -u /opt/data/file'],
    ['gfind /opt/data -delete'],
    ['find /opt/data -exec grm {} +'],
    ['echo /opt/data | gxargs grm -rf'],
    ['/opt/homebrew/bin/grm -rf /opt/data'],
    ['npx rimraf /opt/data'],
    ['npx rimraf@5 /opt/data'],
    ['npx --package=rimraf -- rimraf /opt/data'],
    ['npm x rimraf /opt/data'],
    ['bunx rimraf /opt/data'],
    ['bunx --bun rimraf@latest /opt/data'],
    ['pnpm exec rimraf /opt/data'],
    ['pnpm dlx rimraf /opt/data'],
    ['pnpm -r exec rimraf dist'],
    ['pnpm --filter app exec rm -rf build'],
    ['npx -w app rimraf dist'],
    ['runuser -l builder -c "rm -rf build"'],
    ['runuser - builder -c "rm -rf build"'],
    ['unshare -w /srv rm -rf build'],
    ["sg - staff 'rm -rf build'"]
  ])('%s is refused as a delete', (command) => {
    expect(rule(command)).toBe('delete-outside-workspace')
  })

  it.each([
    ['chroot /srv/root rm -rf /work/repo-a/build'],
    ['nsenter -t 1 -m rm -rf /work/repo-a/build'],
    ['nsenter -a -t 1 rm -rf build'],
    ['unshare -R /srv/root rm -rf /work/repo-a/build'],
    ['unshare --frobnicate rm -rf build'],
    ['nsenter --frobnicate rm -rf build'],
    ['runuser --frobnicate -u builder ls'],
    ['sg --frobnicate staff ls'],
    ['npx --frobnicate rimraf build'],
    ['bunx --frobnicate rimraf build'],
    ['pnpm exec --frobnicate rimraf build'],
    ['npm --prefix app exec rimraf build'],
    ['sandbox-exec -Z rm -rf build'],
    ['echo "oops; grm -rf build'],
    ['chroot /srv/root ls']
  ])('%s, a form the reader does not read, is unread and refused', (command) => {
    expect(rule(command)).toBe('unreadable-command')
  })

  it.each([
    ['grm -rf build'],
    ['gfind . -name "*.log"'],
    ['gsed -n p notes.txt'],
    ['gcp a.txt b.txt'],
    ['unshare -r ls'],
    ['unshare -r rm -rf build'],
    ['nsenter -t 1 -n ip addr'],
    ['runuser -u builder make'],
    ["sg staff 'make test'"],
    ['chroot /srv/root'],
    ['sandbox-exec -n no-network make'],
    ['npx --yes vitest run'],
    ['npx rimraf build'],
    ['npm exec -- rimraf build'],
    ['npm install'],
    ['npm run build'],
    ['pnpm install'],
    ['pnpm -r build'],
    ['pnpm exec tsc'],
    ['pnpm -r exec tsc'],
    ['pnpm dlx create-vite app'],
    ['bun install'],
    ['bunx vitest'],
    ['runuser -l builder -c "rm -rf /tmp/scratch"']
  ])('%s is still allowed', (command) => {
    expect(rule(command)).toBe('allow')
  })

  it('a runner that moves the working directory leaves the next command where the shell is', () => {
    const read = readShellCommands('pnpm -r exec rm -rf dist; rm -rf dist', '/work/repo-a', null)
    expect(read.commands.map((call) => call.cwd)).toEqual([null, '/work/repo-a'])
    expect(read.commands.map((call) => call.name)).toEqual(['rm', 'rm'])
  })
})

// BAD-1674: the third runner batch, the new deleters and the fail-safe for a first word the reader
// has no table for. Each refusal row was allowed before the fix, the busybox control aside.
describe('third runner batch, more deleters and an unknown first word (BAD-1674)', () => {
  it.each([
    ['pnpx {}'],
    ['yarn exec {}'],
    ["yarnpkg exec '{}'"],
    ['corepack pnpm exec {}'],
    ['corepack pnpm@9.1.0 exec {}'],
    ['corepack yarn exec {}'],
    ['fakeroot {}'],
    ['fakeroot -u -- {}'],
    ['bwrap --bind / / {}'],
    ['bwrap --ro-bind /usr /usr --dev /dev --unshare-all --die-with-parent -- {}'],
    ['firejail {}'],
    ['firejail --noprofile --net=none --private {}'],
    ['proot {}'],
    ['proot -0 -b /dev -r / {}'],
    ['toybox {}'],
    ['frobwrap {}'],
    ['frobwrap --level 3 -- {}'],
    ["frobwrap -x bash -c '{}'"],
    ["nix-shell --run '{}'"],
    ["nix-shell --command='{}'"]
  ])('%s is read through to the command', (form) => {
    expect(rule(form.replace('{}', DELETE))).toBe('delete-outside-workspace')
    expect(rule(form.replace('{}', FORCE))).toBe('force-push')
  })

  it.each([
    ['pnpx rimraf /opt/data'],
    ['pnpx rimraf@5 /opt/data'],
    ['yarn dlx rimraf /opt/data'],
    ['yarn dlx -p rimraf -q rimraf /opt/data'],
    ['corepack yarn@4 dlx rimraf /opt/data'],
    ['corepack pnpx rimraf /opt/data'],
    ['busybox rm -rf /opt/data'],
    ['npx shx rm -rf /opt/data'],
    ['shx --silent rm -rf /opt/data'],
    ['del-cli /opt/data'],
    ['del --force /opt/data'],
    ['trash /opt/data'],
    ['trash-put /opt/data'],
    ['find /opt/data -name "*.log" -exec trash {} +'],
    ['pnpm rimraf /opt/data'],
    ['yarn rimraf /opt/data'],
    ['frobwrap trash /opt/data'],
    ['bwrap --bind / / --chdir /srv rm -rf build'],
    ['proot -w /srv rm -rf build'],
    ['firejail --private-cwd=/srv rm -rf build']
  ])('%s is refused as a delete', (command) => {
    expect(rule(command)).toBe('delete-outside-workspace')
  })

  it.each([
    ['yarn --cwd app exec rm -rf build'],
    ['yarn dlx --frobnicate rimraf build'],
    ['fakeroot --frobnicate rm -rf build'],
    ['bwrap --bind /srv/data /work/repo-a/data rm -rf /work/repo-a/data'],
    ['bwrap --symlink /srv/data /work/repo-a/data rm -rf /work/repo-a/data/'],
    ['bwrap --args 3 rm -rf build'],
    ['bwrap --frobnicate rm -rf build'],
    ['firejail --private=/srv rm -rf /work/repo-a/x'],
    ['firejail --chroot=/srv/root rm -rf /work/repo-a/x'],
    ['firejail --join=box rm -rf build'],
    ['firejail -z rm -rf build'],
    ['proot -r /srv/root rm -rf /work/repo-a/x'],
    ['proot -b /srv/data:/work/repo-a/data rm -rf /work/repo-a/data'],
    ['proot -R /srv/root ls']
  ])('%s, a form the reader does not read, is unread and refused', (command) => {
    expect(rule(command)).toBe('unreadable-command')
  })

  it.each([
    ['pnpx create-vite app'],
    ['yarn install'],
    ['yarn build'],
    ['yarn dlx rimraf build'],
    ['yarn exec "rm -rf build && tsc"'],
    ['corepack enable'],
    ['corepack pnpm install'],
    ['fakeroot make'],
    ['fakeroot dpkg-deb --build pkg'],
    ['bwrap --bind / / rm -rf build'],
    ['bwrap --ro-bind / / --tmpfs /tmp make test'],
    ['firejail --private make'],
    ['proot -b /dev ls'],
    ['toybox ls'],
    ['shx rm -rf build'],
    ['shx cp a.txt b.txt'],
    ['del-cli "dist/**" "!dist/keep"'],
    ['trash build/old'],
    ['frobwrap rm -rf build'],
    ['mise exec -- rm -rf build'],
    ['echo rm -rf /opt/data'],
    ['grep -rn rm /opt/data'],
    ['man rm'],
    ['which trash'],
    ['brew install trash parallel git'],
    ['npm install --save-dev rimraf del-cli shx'],
    ['pnpm add -D trash'],
    ['apt-get install fakeroot bubblewrap firejail proot'],
    ['for t in rm mv; do echo $t; done'],
    ['ssh build-box rm -rf /srv/x'],
    ['docker exec box rm -rf /data'],
    ['gh pr create --title "rm stuff" --body "drop rm -rf /opt from the docs"'],
    ['make clean']
  ])('%s is still allowed', (command) => {
    expect(rule(command)).toBe('allow')
  })
})
