// SLRM-1394 test fixture: an app process reduced to what matters for a chat-survive broker. Run
// under tsx. It plans and spawns the broker exactly as the app would (detached, with a report
// channel), around upstream's real provider supervisor running FIXTURE_PROVIDER, then relays its
// own stdin to the broker and the broker's stdout to its own. Its first stderr line is the broker's
// identity as JSON; it ends with `exit <code> <signal>` when the broker exits. FIXTURE_PROVIDER_EXEC
// names upstream's native launcher, which the broker then runs in place of the supervisor.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnProcess } from '@orca/process-host'
import { supervisedPosixLaunch } from '../../provider-process/provider-process-supervisor'
import { chatSurviveSocketDir, planChatSurviveBrokerSpawn } from './chat-survive-launch'

const provider = process.env.FIXTURE_PROVIDER ?? ''
const orphanTimeoutMs = Number(process.env.FIXTURE_ORPHAN_TIMEOUT_MS ?? '60000')
const socketBase = process.env.FIXTURE_SOCKET_BASE
const providerExec = process.env.FIXTURE_PROVIDER_EXEC || null
const tsxLoader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href

// Upstream's Node supervisor, as `spawnProviderProcess` builds it for a chat-survive spawn. This
// process has no app environment, so it cannot ask that function for the spec (SLRM-2316).
// FIXTURE_PROVIDER_COMMAND replaces the provider with a command that takes no arguments.
const providerCommand = process.env.FIXTURE_PROVIDER_COMMAND
const launch = supervisedPosixLaunch(
  providerCommand
    ? { command: providerCommand, args: [] }
    : { command: process.execPath, args: ['-e', provider] },
  process.env
)
const supervisor = {
  program: launch.command,
  args: launch.args,
  env: launch.env,
  cwd: process.cwd(),
  detached: true
}
// Plans and spawns the broker once its socket folder is made, as the app's launch check does.
async function main(): Promise<void> {
  const socketDir = await chatSurviveSocketDir(socketBase)
  const plan = planChatSurviveBrokerSpawn(supervisor, {
    entryPath: join(import.meta.dirname, 'chat-survive-broker-entry.ts'),
    socketDir,
    orphanTimeoutMs,
    providerExec
  })
  if (!plan) {
    process.stderr.write('{"error":"no plan"}\n')
    process.exit(2)
  }
  const broker = spawnProcess({
    ...plan.spawn,
    // The broker is a TypeScript file here; the app runs the built JavaScript.
    args: ['--import', tsxLoader, ...(plan.spawn.args ?? [])],
    stdio: ['pipe', 'pipe', 'pipe', 'ipc']
  })
  broker.on('message', () => {})
  broker.once('spawn', () => {
    process.stderr.write(
      `${JSON.stringify({ brokerPid: broker.pid, socketPath: plan.socketPath, token: plan.token })}\n`
    )
  })
  process.stdin.pipe(broker.stdin)
  broker.stdout.pipe(process.stdout)
  broker.stderr.pipe(process.stderr)
  for (const stream of [
    broker.stdin,
    broker.stdout,
    broker.stderr,
    process.stdout,
    process.stderr
  ]) {
    stream.on('error', () => {})
  }
  broker.once('exit', (code, signal) => {
    process.stderr.write(`exit ${code} ${signal}\n`, () => process.exit(0))
  })
}

void main()
