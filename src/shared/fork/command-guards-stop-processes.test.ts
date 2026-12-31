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

  // BAD-2203: the next spelling after pkill, ids looked up by name. Each was allowed before.
  it.each([
    'pgrep -f node | xargs kill',
    'pgrep node | xargs -r kill -9',
    'kill $(pgrep node)',
    'kill -9 `pgrep -f vite`',
    'kill "$(pgrep -f vite | head -1)"',
    'kill $(pidof node)',
    'pidof node | xargs kill',
    "ps aux | grep node | grep -v grep | awk '{print $2}' | xargs kill",
    "kill -9 $(ps -ef | grep '[n]ode' | awk '{print $2}')",
    "ps aux | awk '/node/ {print $2}' | xargs kill",
    'kill $(ps -C node -o pid=)',
    'lsof -t -c node | xargs kill',
    'PID=$(pgrep -f server.js); kill $PID',
    'PID=$(pgrep -f server.js) && [ -n "$PID" ] && kill -9 "${PID}"',
    'A=$(pgrep node); B=$A; kill $B',
    'for pid in $(pgrep node); do kill $pid; done',
    'pgrep node | while read -r pid; do kill "$pid"; done',
    "pgrep node | xargs -I{} sh -c 'kill {}'",
    'pgrep node | xargs sh -c \'kill "$@"\' _',
    '{ pgrep node; pgrep vite; } | xargs kill',
    '(pgrep node) | xargs sudo kill',
    "bash -c 'kill $(pgrep node)'",
    'Stop-Process -Name node',
    'stop-process -n node -Force',
    'Stop-Process -ProcessName:node',
    'spps -Name node',
    'kill -Name node',
    'Get-Process node | Stop-Process',
    'Get-Process -Name node | Stop-Process -Force',
    "Get-Process | Where-Object { $_.Name -eq 'node' } | Stop-Process",
    'gps node | kill',
    'Get-Process node | ForEach-Object { Stop-Process -Id $_.Id }'
  ])('refuses ids found by name: %s', (command) => {
    expect(verdict(command)).toMatchObject({
      allowed: false,
      rule: 'stop-other-processes',
      reason: expect.stringContaining('`kill PID`')
    })
  })

  it.each([
    'pgrep -P 4242 | xargs kill',
    'kill $(pgrep -P 4242)',
    'kill $(pgrep -P $$ node)',
    'CHILDREN=$(pgrep -P "$pid"); kill $CHILDREN',
    'lsof -ti :3000 | xargs kill',
    "lsof -i :3000 | grep LISTEN | awk '{print $2}' | xargs kill",
    'PID=$(lsof -ti tcp:3000); kill -9 $PID',
    'for pid in $(lsof -ti :3000); do kill $pid; done',
    'cat server.pid | xargs kill',
    'kill $(cat server.pid)',
    'kill $(jobs -p)',
    'jobs -p | xargs kill',
    'kill $(ps -o pid= --ppid 4242)',
    "ps -p 4242 -o pid,comm | grep node | awk '{print $1}' | xargs kill",
    "ps -A -o ppid,pid | awk '$1==4242 {print $2}' | xargs kill",
    'pgrep -fl node; kill 4242',
    'pgrep -f vite && kill 4242',
    'if pgrep -f vite; then kill "$VITE_PID"; fi',
    'ps -p 4242 -o comm= | grep -q node && kill 4242',
    'ps aux | grep node',
    'PID=$(pgrep node); echo $PID; kill 4242',
    'PID=$(pgrep node); PID=4242; kill $PID',
    'pgrep node | while read -r pid; do ps -p "$pid"; done; kill 4242',
    'pgrep node | xargs kill -0',
    'npm start & SERVER_PID=$!; sleep 5; kill $SERVER_PID',
    'kill -n 9 4242',
    'Stop-Process -Id 4242',
    'Stop-Process 4242 -Force',
    'Stop-Process -Name node -WhatIf',
    'Get-Process -Id 4242 | Stop-Process',
    'Get-Process node',
    'git commit -m "Refuse pgrep node | xargs kill"'
  ])("allows ids that are the agent's own to know: %s", (command) => {
    expect(verdict(command)).toEqual({ allowed: true })
  })

  // BAD-2302: a process manager's own word for everything, and whatever holds a port.
  it.each([
    'pm2 delete all',
    'pm2 -s delete all',
    'pm2 del all --silent',
    'pm2 stop all',
    'pm2 stop web all',
    'pm2 kill',
    'npx pm2 kill',
    'sudo pm2 delete all',
    'fuser -k 3000/tcp',
    'fuser -k -n tcp 3000',
    'fuser -n tcp -k 3000',
    'fuser -KILL -k 3000/tcp',
    'fuser -skn tcp 3000',
    'fuser --kill 3000/tcp',
    "P=pkill sh -c '$P node'",
    'P=pkill bash -c "$P node"',
    'P="pkill -f" sh -c \'$P node\'',
    "A=1 P=pkill B=2 sh -c '$P node'",
    "env P=pkill sh -c '$P node'",
    "sudo P=pkill sh -c '$P node'",
    "P=pkill eval '$P node'",
    'P=pkill sh -c \'sh -c "\\$P node"\'',
    "P=pkill bash <<'EOF'\n$P node\nEOF",
    "if P=pkill sh -c '$P node'; then ls; fi",
    'P=pkill; P=echo sh -c "$P node"'
  ])('refuses %s', (command) => {
    expect(verdict(command)).toMatchObject({ allowed: false, rule: 'stop-other-processes' })
  })

  it.each([
    'pm2 restart web',
    'pm2 start web',
    'pm2 stop web',
    'pm2 delete web',
    'pm2 -s delete web && pm2 save',
    'pm2 delete 3',
    'pm2 start ecosystem.config.js --only web',
    'pm2 start kill.js -- stop all',
    'pm2 logs all --lines 20',
    'pm2 jlist',
    'pm2 kill --help',
    'fuser 3000/tcp',
    'fuser -v -n tcp 3000',
    'fuser -l',
    'npm install -g pm2',
    'rg "pm2 delete all" docs',
    'docker exec web pm2 kill',
    "P=pkill sh -c 'echo done'",
    "P=echo sh -c '$P node'",
    'P=pkill sh -c true; $P node',
    "NODE_ENV=test sh -c 'npm test'",
    'PORT=3000 HOST=::1 bash -c "npm start"'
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
