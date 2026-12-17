// Runs the real share Worker in workerd (`wrangler dev`) on a free loopback port, with local D1
// and R2 in a temporary folder, the D1 migrations applied, and login tokens signed by a key the
// caller holds. Used by this package's tests and by the desktop's tests through the real wiring.
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'

const PACKAGE_DIR = path.resolve(import.meta.dirname, '..')
const WRANGLER = path.join(PACKAGE_DIR, 'node_modules', 'wrangler', 'bin', 'wrangler.js')
export const TEST_ISSUER = 'https://login.example.test'
export const TEST_AUDIENCE = 'orca-share'

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function waitForHealth(origin, child, logs) {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`wrangler dev exited with ${child.exitCode}:\n${logs.join('')}`)
    }
    try {
      const response = await fetch(`${origin}/healthz`)
      if (response.ok) {
        return
      }
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`wrangler dev did not answer within 60s:\n${logs.join('')}`)
}

/**
 * Starts the Worker. `vars` override wrangler.jsonc's. Returns its origin, a token minter for
 * accounts, and stop().
 */
export async function startLocalShareWorker({ vars = {} } = {}) {
  if (!existsSync(WRANGLER)) {
    throw new Error('wrangler is not installed: run `pnpm install` in cloud/ first.')
  }
  const persist = await mkdtemp(path.join(tmpdir(), 'blackfish-share-'))
  const { privateKey, publicKey } = await generateKeyPair('ES256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'ES256', use: 'sig' }
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1', NO_COLOR: '1' }
  await promisify(execFile)(
    process.execPath,
    [WRANGLER, 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', persist],
    { cwd: PACKAGE_DIR, env }
  )
  const allVars = {
    PUBLIC_ORIGIN: origin,
    AUTH_JWKS: JSON.stringify({ keys: [jwk] }),
    // BAD-1914: tests never read upstream's live kill list; a test that wants one passes its own.
    UPSTREAM_KILL_LIST_URL: 'http://127.0.0.1:9/plugins/kill-list.json',
    ...vars
  }
  const args = [WRANGLER, 'dev', '--ip', '127.0.0.1', '--port', String(port), '--persist-to', persist]
  args.push('--inspector-port', String(await freePort()), '--show-interactive-dev-session=false')
  for (const [name, value] of Object.entries(allVars)) {
    args.push('--var', `${name}:${value}`)
  }
  const child = spawn(process.execPath, args, { cwd: PACKAGE_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const logs = []
  child.stdout.on('data', (chunk) => logs.push(String(chunk)))
  child.stderr.on('data', (chunk) => logs.push(String(chunk)))
  try {
    await waitForHealth(origin, child, logs)
  } catch (error) {
    child.kill('SIGTERM')
    await rm(persist, { recursive: true, force: true })
    throw error
  }
  return {
    origin,
    logs,
    /** A login-service-shaped access token for `sub`. */
    token(sub, claims = {}, { audience = TEST_AUDIENCE, expiresIn = '15m', key = privateKey } = {}) {
      return new SignJWT({ purpose: 'access', ...claims })
        .setProtectedHeader({ alg: 'ES256', kid: 'test-key' })
        .setIssuer(TEST_ISSUER)
        .setAudience(audience)
        .setSubject(sub)
        .setIssuedAt()
        .setExpirationTime(expiresIn)
        .sign(key)
    },
    async stop() {
      if (child.exitCode === null) {
        const exited = new Promise((resolve) => child.once('exit', resolve))
        child.kill('SIGTERM')
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))])
      }
      await rm(persist, { recursive: true, force: true })
    }
  }
}
