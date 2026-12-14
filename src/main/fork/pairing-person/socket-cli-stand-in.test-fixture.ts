// BAD-1761: a stand-in orca CLI for the person check's tests. A real node process under a shell
// named `argv0` (`exec -a`, so no binary is copied) connects to the runtime socket itself, sends one
// request with the process id it chooses, and prints the reply. Since the host walks from the
// process the kernel names as the socket's peer, only a process that connects can stand in for the
// CLI: a pid of some other process sent from the test reads as a forged one.
import { execFile, spawn, type ChildProcess } from 'node:child_process'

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
