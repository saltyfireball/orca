// BAD-1761: a stand-in orca CLI for the person check's tests. A real node process under a shell
// named `argv0` (`exec -a`, so no binary is copied) connects to the runtime socket itself, sends one
// request with the process id it chooses, and prints the reply. Since the host walks from the
// process the kernel names as the socket's peer, only a process that connects can stand in for the
// CLI: a pid of some other process sent from the test reads as a forged one.
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const CLIENT = `
const net = require('node:net')
const request = JSON.parse(process.env.STAND_IN_REQUEST)
const claim = process.env.STAND_IN_CLAIM
if (claim === 'own') request.callerProcessId = process.pid
else if (claim !== 'none') request.callerProcessId = Number(claim)
const socket = net.connect(process.env.STAND_IN_ENDPOINT, () => {
  socket.write(JSON.stringify(request) + '\\n')
})
let buffer = ''
socket.setEncoding('utf8')
socket.on('data', (chunk) => {
  buffer += chunk
  for (const line of buffer.split('\\n').slice(0, -1)) {
    if (line.trim() && !JSON.parse(line)._keepalive) {
      process.stdout.write(line)
      socket.end()
      process.exit(0)
    }
  }
  buffer = buffer.slice(buffer.lastIndexOf('\\n') + 1)
})
socket.on('error', (error) => { process.stderr.write(String(error)); process.exit(1) })
`

/** BAD-1863: a shell the host starts (a precheck, a hook) runs the stand-in as this command with
 *  `standInCliEnv` in its environment, and prints the reply. */
export const STAND_IN_COMMAND = '"$STAND_IN_NODE" -e "$STAND_IN_CLIENT"'

export function standInCliEnv(
  endpoint: string,
  request: Record<string, unknown>
): Record<string, string> {
  return {
    STAND_IN_NODE: process.execPath,
    STAND_IN_CLIENT: CLIENT,
    STAND_IN_ENDPOINT: endpoint,
    STAND_IN_REQUEST: JSON.stringify(request),
    STAND_IN_CLAIM: 'own'
  }
}

/** Which process id the stand-in sends: its own (as the orca CLI does), none, or another's. */
export type StandInClaim = 'own' | 'none' | number

/** Sends `request` from a node process started under a shell named `argv0`; returns the reply. */
export function standInCliCall(
  argv0: string,
  endpoint: string,
  request: Record<string, unknown>,
  claim: StandInClaim = 'own'
): Promise<Record<string, unknown>> {
  const command = `exec -a ${argv0} bash -c '"$STAND_IN_NODE" -e "$STAND_IN_CLIENT"; :'`
  return new Promise((resolve, reject) => {
    execFile(
      'bash',
      ['-c', command],
      {
        timeout: 15_000,
        env: {
          ...process.env,
          STAND_IN_NODE: process.execPath,
          STAND_IN_CLIENT: CLIENT,
          STAND_IN_ENDPOINT: endpoint,
          STAND_IN_REQUEST: JSON.stringify(request),
          STAND_IN_CLAIM: String(claim)
        }
      },
      (error, stdout, stderr) => {
        if (!stdout) {
          reject(error ?? new Error(`the stand-in CLI gave no reply: ${stderr}`))
          return
        }
        resolve(JSON.parse(stdout) as Record<string, unknown>)
      }
    )
  })
}

// BAD-1821: the stand-in runs in a background shell whose parent exits first, as an agent's wrapper
// left running does. On Linux the orphan goes to a subreaper named systemd (as `systemd --user` is),
// set up with prctl by perl, so it lands under this test and not under whatever runs the test; on
// macOS it goes to launchd.
const PRCTL = { x64: 157, arm64: 167 } as Record<string, number>
const ORPHAN = `while kill -0 "$STAND_IN_PARENT" 2>/dev/null; do sleep 0.02; done; "$STAND_IN_NODE" -e "$STAND_IN_CLIENT"; :`
const MIDDLE = `STAND_IN_PARENT=$$ sh -c "$STAND_IN_ORPHAN" & exit 0`

/** Whether this host can run `standInOrphanCliCall`. */
export function standInOrphanSupported(): boolean {
  return process.platform === 'darwin' || (process.platform === 'linux' && process.arch in PRCTL)
}

/** Sends `request` from a node stand-in whose wrapper shell (`sh`) lost its parent before the call. */
export function standInOrphanCliCall(
  endpoint: string,
  request: Record<string, unknown>,
  children: ChildProcess[]
): Promise<Record<string, unknown>> {
  const reaper =
    process.platform === 'linux'
      ? [
          '/usr/bin/perl',
          [
            '-e',
            // Named systemd before the wrapper starts; then lets go of the reply's pipe and waits for the shell it adopts.
            `syscall(${PRCTL[process.arch]}, 36, 1, 0, 0, 0) == 0 or die "prctl: $!"; $0 = "systemd"; system("bash", "-c", $ENV{STAND_IN_MIDDLE}); close STDOUT; close STDERR; 1 while wait() != -1`
          ]
        ]
      : ['bash', ['-c', MIDDLE]]
  return new Promise((resolve, reject) => {
    const child = execFile(
      reaper[0] as string,
      reaper[1] as string[],
      {
        timeout: 15_000,
        env: {
          ...process.env,
          STAND_IN_NODE: process.execPath,
          STAND_IN_CLIENT: CLIENT,
          STAND_IN_ENDPOINT: endpoint,
          STAND_IN_REQUEST: JSON.stringify(request),
          STAND_IN_CLAIM: 'own',
          STAND_IN_ORPHAN: ORPHAN,
          STAND_IN_MIDDLE: MIDDLE
        }
      },
      (error, stdout, stderr) => {
        if (!stdout) {
          reject(error ?? new Error(`the stand-in CLI gave no reply: ${stderr}`))
          return
        }
        resolve(JSON.parse(stdout) as Record<string, unknown>)
      }
    )
    children.push(child)
  })
}

/** A plain process under a shell named `argv0` that connects to nothing; returns its pid. */
export async function idleProcessUnder(argv0: string, children: ChildProcess[]): Promise<number> {
  const child = spawn('bash', ['-c', `exec -a ${argv0} bash -c 'sleep 60; :'`], {
    stdio: 'ignore'
  })
  children.push(child)
  for (let i = 0; i < 200; i++) {
    const pid = await new Promise<number>((resolve) =>
      execFile('pgrep', ['-P', String(child.pid)], (_error, stdout) => resolve(Number(stdout)))
    )
    if (pid > 1) {
      return pid
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('the idle process did not start')
}

/** BAD-1825: a plain shell standing in for an Orca pane's shell. Each `run()` starts one stand-in
 *  CLI as its child, which sends `request` and gives the reply. */
export type StandInPane = { pid: number; run: () => Promise<Record<string, unknown>> }

export function standInPane(
  endpoint: string,
  request: Record<string, unknown>,
  children: ChildProcess[]
): StandInPane {
  const shell = spawn(
    'bash',
    ['-c', 'while read -r _; do "$STAND_IN_NODE" -e "$STAND_IN_CLIENT"; echo; done'],
    {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: {
        ...process.env,
        STAND_IN_NODE: process.execPath,
        STAND_IN_CLIENT: CLIENT,
        STAND_IN_ENDPOINT: endpoint,
        STAND_IN_REQUEST: JSON.stringify(request),
        STAND_IN_CLAIM: 'own'
      }
    }
  )
  children.push(shell)
  const replies = createInterface({ input: shell.stdout! })
  const waiting: ((line: string) => void)[] = []
  replies.on('line', (line) => waiting.shift()?.(line))
  return {
    pid: shell.pid!,
    run: () =>
      new Promise((resolve) => {
        waiting.push((line) => resolve(JSON.parse(line) as Record<string, unknown>))
        shell.stdin!.write('\n')
      })
  }
}

/** BAD-1871: a stand-in pane whose shell can also start background jobs, as an agent's
 *  `(wait; orca ...) &` does: `startJob(n)` gives job n's subshell pid; `releaseJob(n)` lets it run
 *  the stand-in CLI and gives its reply. `shellPid()` is the shell's own process. With
 *  `loginWrapper`, the registered process (`pid`) is a stand-in for macOS's `/usr/bin/login` (bash
 *  under that name, by `exec -a`) and the shell is its child, started as bash and exec'd under the
 *  name `-zsh`, as macOS's trampoline exec's the login shell. */
export type StandInJobPane = StandInPane & {
  startJob: (n?: number) => Promise<number>
  releaseJob: (n?: number) => Promise<Record<string, unknown>>
  shellPid: () => Promise<number>
}

export function standInJobPane(
  endpoint: string,
  request: Record<string, unknown>,
  children: ChildProcess[],
  dir: string,
  options: { loginWrapper?: boolean } = {}
): StandInJobPane {
  const script = [
    'while read -r cmd n; do',
    '  if [ "$cmd" = job ]; then',
    '    ( read -r _ < "$STAND_IN_DIR/job$n.fifo"; "$STAND_IN_NODE" -e "$STAND_IN_CLIENT" > "$STAND_IN_DIR/job$n.out"; : ) &',
    '    echo "job $!"',
    '  elif [ "$cmd" = pid ]; then',
    '    echo "pid $$"',
    '  else',
    '    "$STAND_IN_NODE" -e "$STAND_IN_CLIENT"; echo',
    '  fi',
    'done'
  ].join('\n')
  // The wrapper stays the shell's parent (`; :` keeps bash from exec'ing its last command).
  const wrapped = `exec -a /usr/bin/login bash -c 'bash -c "$STAND_IN_SHELL"; :'`
  const shell = spawn('bash', ['-c', options.loginWrapper ? wrapped : script], {
    stdio: ['pipe', 'pipe', 'ignore'],
    env: {
      ...process.env,
      STAND_IN_NODE: process.execPath,
      STAND_IN_CLIENT: CLIENT,
      STAND_IN_ENDPOINT: endpoint,
      STAND_IN_REQUEST: JSON.stringify(request),
      STAND_IN_CLAIM: 'own',
      STAND_IN_DIR: dir,
      STAND_IN_PANE: script,
      STAND_IN_SHELL: 'exec -a -zsh bash -c "$STAND_IN_PANE"'
    }
  })
  children.push(shell)
  const replies = createInterface({ input: shell.stdout! })
  const waiting: ((line: string) => void)[] = []
  replies.on('line', (line) => waiting.shift()?.(line))
  const line = (input: string) =>
    new Promise<string>((resolve) => {
      waiting.push(resolve)
      shell.stdin!.write(input)
    })
  return {
    pid: shell.pid!,
    run: async () => JSON.parse(await line('\n')) as Record<string, unknown>,
    shellPid: async () => Number((await line('pid\n')).split(' ')[1]),
    startJob: async (n = 0) => {
      execFileSync('mkfifo', [`${dir}/job${n}.fifo`])
      return Number((await line(`job ${n}\n`)).split(' ')[1])
    },
    releaseJob: async (n = 0) => {
      const out = `${dir}/job${n}.out`
      writeFileSync(`${dir}/job${n}.fifo`, 'go\n')
      for (let i = 0; i < 600; i++) {
        const text = existsSync(out) ? readFileSync(out, 'utf8') : ''
        if (text.trim()) {
          return JSON.parse(text) as Record<string, unknown>
        }
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      throw new Error('the background job gave no reply')
    }
  }
}
