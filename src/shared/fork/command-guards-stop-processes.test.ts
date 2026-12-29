// BAD-2179: one agent's clean-up does not end the person's servers, other agents or Orca. Each
// refused row was allowed before.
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

const verdict = (command: string) => evaluateCommandGuard(command, ctx)

describe('stop-other-processes (BAD-2179)', () => {
  it.each([
    'pkill -f node',
    'pkill node',
    'pkill -9 -u dev node',
    'pkill -PIPE node',
    'pkill --signal KILL --full vite',
    // Every program whose own parent ended is a child of 1.
    'pkill -P 1 node',
    'pkill -v -P 4242',
    // BSD pkill reads this -P as one more pattern.
    'pkill node -P 4242',
    'killall node',
    'killall -9 node',
    'kill -9 -1',
    'kill -- -1',
    'kill -s KILL -1',
    'kill -KILL -- -1',
    'kill -1 -1',
    'kill 4242 -1',
    'taskkill /IM node.exe',
    'taskkill /F /im node.exe /T',
    'taskkill //F //IM node.exe',
    'taskkill.exe /F /FI "IMAGENAME eq node.exe"',
    'sudo pkill -f node',
    'env A=1 killall node',
    "sh -c 'pkill -f node; npm start'",
    '/usr/bin/pkill -f node',
    'echo node | xargs killall',
    'x="$(pkill -f node)"',
    'frobwrap pkill -f node',
    'npm run build || pkill -f esbuild'
  ])('refuses %s', (command) => {
    expect(verdict(command)).toMatchObject({
      allowed: false,
      rule: 'stop-other-processes',
      reason: expect.stringContaining('`kill PID`')
    })
  })

  it.each([
    'kill 4242',
    'kill %1',
    'kill -9 4242',
    'kill -1 4242',
    'kill -s HUP 4242 4243',
    'kill -TERM -- -4242',
    'kill -9 -4242',
    'kill -0 4242',
    'kill -l',
    'kill "$SERVER_PID"',
    'kill $(lsof -ti :3000)',
    'lsof -ti :3000 | xargs kill -9',
    'trap \'kill "$pid"\' EXIT; npm start & pid=$!',
    'pkill -P 4242',
    'pkill -P4242 node',
    'pkill -TERM -P "$pid"',
    'pkill -fP $$ node',
    'pkill --parent=4242',
    'pkill -g 4242',
    'pkill -F server.pid',
    'pgrep -f runner | xargs -n1 pkill -P',
    'pkill -0 -f vite',
    'pkill --help',
    'command -v pkill',
    'pgrep -fl node',
    'taskkill /PID 4242 /F',
    'man pkill',
    'echo "never run pkill -f node"',
    'git commit -m "Stop using killall node"',
    'rg "pkill|killall" src',
    'docker exec web pkill -f node',
    'tmux kill-session -t job'
  ])('allows %s', (command) => {
    expect(verdict(command)).toEqual({ allowed: true })
  })

  it('goes off like the other rules, and only by a person', () => {
    const off = { ...ctx, off: new Set(['stop-other-processes'] as const) }
    expect(evaluateCommandGuard('pkill -f node', off)).toEqual({ allowed: true })
    expect(verdict('orca command-guards allow stop-other-processes')).toMatchObject({
      rule: 'guard-config'
    })
    expect(
      verdict('orca settings set forkCommandGuardDisabledRules stop-other-processes')
    ).toMatchObject({ rule: 'guard-config' })
  })
})
