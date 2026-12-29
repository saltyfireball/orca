// Runs the connector Worker in workerd through `wrangler dev` (local D1 and Durable Objects in a temp
// folder), and signs webhooks the way GitHub, Linear and Slack do. Shared by this package's tests and
// the desktop's wiring test (src/main/fork/blackfish-connector/). Test secrets only.
import { spawn, type ChildProcess } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startOnFreePorts } from '../../../packages/blackfish-worker-kit/src/testing/free-ports'

export const PACKAGE_DIR = join(import.meta.dirname, '..')
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export type LocalWorker = {
  origin: string
  adminToken: string
  stop: () => Promise<void>
  log: () => string
  admin: (
    method: string,
    path: string,
    body?: unknown
  ) => Promise<{ status: number; json: unknown }>
}

type WorkerOptions = {
  stateDir?: string
  rateLimits?: Partial<
    Record<'IP_LIMIT' | 'CONNECT_IP_LIMIT' | 'HOST_LIMIT' | 'HOOK_LIMIT', number>
  >
  /** Stands in for the port pick, to test a port that is taken before the start. */
  pickPorts?: (count: number) => Promise<number[]>
}

/**
 * The Worker on a free port with these vars and secrets, once /health answers. `stateDir` keeps D1 and
 * the Durable Objects in a folder the caller owns (stop leaves it), so a second Worker can stand in
 * for a redeploy over the same state.
 */
export function startConnectorWorker(
  vars: Record<string, string> = {},
  options: WorkerOptions = {}
): Promise<LocalWorker> {
  // Its own inspector port too: two Workers starting at once (parallel test files) would share 9229.
  return startOnFreePorts(
    2,
    ([port, inspectorPort]) => startOnPorts(port!, inspectorPort!, vars, options),
    options.pickPorts
  )
}

async function startOnPorts(
  port: number,
  inspectorPort: number,
  vars: Record<string, string>,
  options: WorkerOptions
): Promise<LocalWorker> {
  const wrangler = join(PACKAGE_DIR, 'node_modules', '.bin', 'wrangler')
  if (!existsSync(wrangler)) {
    throw new Error(
      `wrangler is not installed: run pnpm install in cloud/ (looked for ${wrangler})`
    )
  }
  const adminToken = randomBytes(32).toString('hex')
  const stateDir = options.stateDir ?? mkdtempSync(join(tmpdir(), 'blackfish-connector-'))
  const envFile = join(stateDir, 'vars.env')
  writeFileSync(
    envFile,
    Object.entries({ ADMIN_TOKEN: adminToken, POLL_HOLD_MS: '1500', ...vars })
      .map(([key, value]) => {
        // Single quotes are read literally (a JSON key set keeps its double quotes).
        if (value.includes("'") || value.includes('\n')) {
          throw new Error(`test var ${key} cannot hold a quote or a newline`)
        }
        return `${key}='${value}'`
      })
      .join('\n')
  )
  // BAD-1918: limits other than the deployed ones (scripts/rate-limits.mjs), in a config of its own.
  const configArgs: string[] = []
  if (options.rateLimits) {
    const base = JSON.parse(
      readFileSync(join(PACKAGE_DIR, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, '')
    ) as {
      main: string
      alias?: Record<string, string>
      ratelimits: {
        name: keyof NonNullable<typeof options.rateLimits>
        simple: { limit: number }
      }[]
    }
    const config = {
      ...base,
      $schema: undefined,
      main: join(PACKAGE_DIR, base.main),
      alias: Object.fromEntries(
        Object.entries(base.alias ?? {}).map(([name, path]) => [name, join(PACKAGE_DIR, path)])
      ),
      ratelimits: base.ratelimits.map((entry) => ({
        ...entry,
        simple: { ...entry.simple, limit: options.rateLimits?.[entry.name] ?? entry.simple.limit }
      }))
    }
    const file = join(stateDir, 'wrangler.json')
    writeFileSync(file, JSON.stringify(config))
    configArgs.push('--config', file)
  }
  // Its own process group, so stop() ends wrangler and workerd together (by this pid only).
  const dev: ChildProcess = spawn(
    wrangler,
    [
      'dev',
      ...configArgs,
      '--port',
      String(port),
      '--inspector-port',
      String(inspectorPort),
      '--ip',
      '127.0.0.1',
      '--persist-to',
      join(stateDir, 'state'),
      '--env-file',
      envFile,
      '--show-interactive-dev-session=false'
    ],
    {
      cwd: PACKAGE_DIR,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' }
    }
  )
  let log = ''
  let exited = false
  // 'close', not 'exit': the log is whole by then.
  dev.on('close', () => (exited = true))
  dev.stdout?.on('data', (chunk) => (log += chunk))
  dev.stderr?.on('data', (chunk) => (log += chunk))
  const origin = `http://127.0.0.1:${port}`
  const stop = async () => {
    for (const signal of ['SIGINT', 'SIGKILL'] as const) {
      if (exited) {
        break
      }
      try {
        process.kill(-dev.pid!, signal)
      } catch {
        break
      }
      await sleep(signal === 'SIGINT' ? 1000 : 0)
    }
    if (!options.stateDir) {
      rmSync(stateDir, { recursive: true, force: true })
    }
  }
  for (let attempt = 0; ; attempt++) {
    try {
      // Its own word first: on a taken port another test's Worker answers /health.
      if (log.includes('Ready on') && (await fetch(`${origin}/health`)).ok) {
        break
      }
    } catch {}
    if (exited || attempt > 240) {
      await stop()
      throw new Error(`wrangler dev did not start:\n${log}`)
    }
    await sleep(250)
  }
  const admin = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
    return { status: response.status, json: await response.json().catch(() => null) }
  }
  return { origin, adminToken, stop, log: () => log, admin }
}

const hex = (secret: string, text: string) =>
  createHmac('sha256', secret).update(text).digest('hex')

/** Posts a GitHub webhook signed with `secret` (X-Hub-Signature-256). */
export function postGitHub(
  origin: string,
  secret: string,
  event: string,
  payload: unknown,
  deliveryId: string = crypto.randomUUID()
) {
  const body = JSON.stringify(payload)
  return fetch(`${origin}/webhooks/github`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': event,
      'x-github-delivery': deliveryId,
      'x-hub-signature-256': `sha256=${hex(secret, body)}`
    },
    body
  })
}

/** Posts a Linear webhook signed with `secret` (Linear-Signature), stamped now. */
export function postLinear(
  origin: string,
  secret: string,
  payload: Record<string, unknown>,
  deliveryId: string = crypto.randomUUID()
) {
  const body = JSON.stringify({ webhookTimestamp: Date.now(), ...payload })
  return fetch(`${origin}/webhooks/linear`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'linear-delivery': deliveryId,
      'linear-signature': hex(secret, body)
    },
    body
  })
}

/** Posts a Slack Events API callback signed with `secret` (v0), stamped now. */
export function postSlack(origin: string, secret: string, payload: unknown) {
  const body = JSON.stringify(payload)
  const timestamp = String(Math.floor(Date.now() / 1000))
  return fetch(`${origin}/webhooks/slack`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-slack-request-timestamp': timestamp,
      'x-slack-signature': `v0=${hex(secret, `v0:${timestamp}:${body}`)}`
    },
    body
  })
}

// Made-up fixtures: an installation, a repository and people that exist nowhere.
export const FIXTURE = {
  installationId: 4242001,
  installer: { id: 9900101, login: 'octo-owner' },
  commenter: { id: 9900202, login: 'pat-reviewer' },
  repo: { id: 7700301, full_name: 'octo-owner/sample-repo' },
  linearOrg: 'org-fixture-1',
  linearTeam: { id: 'team-fixture-1', key: 'SMP', name: 'Sample' },
  slackTeam: 'TFIXTURE1'
} as const

export function githubIssueComment(body: string, number = 17) {
  return {
    action: 'created',
    installation: { id: FIXTURE.installationId },
    repository: FIXTURE.repo,
    sender: { ...FIXTURE.commenter, type: 'User' },
    issue: {
      number,
      title: 'Sample issue',
      html_url: `https://github.com/${FIXTURE.repo.full_name}/issues/${number}`
    },
    comment: {
      id: 1,
      body,
      html_url: `https://github.com/${FIXTURE.repo.full_name}/issues/${number}#issuecomment-1`
    }
  }
}

export function githubInstallationCreated() {
  return {
    action: 'created',
    installation: { id: FIXTURE.installationId, account: { login: FIXTURE.installer.login } },
    sender: { ...FIXTURE.installer, type: 'User' }
  }
}

export function linearIssueCreated(title: string) {
  return {
    action: 'create',
    type: 'Issue',
    organizationId: FIXTURE.linearOrg,
    url: 'https://linear.app/sample/issue/SMP-5/sample',
    actor: { id: 'linear-user-2', name: 'Pat', type: 'user' },
    data: {
      id: 'issue-fixture-5',
      identifier: 'SMP-5',
      title,
      description: '',
      teamId: FIXTURE.linearTeam.id,
      team: FIXTURE.linearTeam
    }
  }
}
