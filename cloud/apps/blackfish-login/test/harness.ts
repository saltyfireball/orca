// Runs the real login Worker in workerd (Miniflare) with a local D1 holding the real migrations,
// and a stand-in GitHub on 127.0.0.1 that signs in whichever user the test picks. Also used by the
// desktop's wiring test (src/main/fork/blackfish-cloud/), so it imports nothing from vitest.
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { build } from 'esbuild'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { RATE_LIMITS } from '../scripts/rate-limits.mjs'

const APP_DIR = join(import.meta.dirname, '..')

export type FakeGitHubUser = {
  id: number
  login: string
  name?: string
  /** The primary, verified address. */
  email?: string
  /** More addresses on /user/emails, verified or not. */
  otherEmails?: Array<{ email: string; verified: boolean }>
}

export type FakeGitHub = {
  url: string
  /** Who the next GitHub sign-in is; null makes GitHub report the person said no. */
  user: FakeGitHubUser | null
  /** Every GitHub code handed out, so a test can see GitHub was really asked. */
  codes: Map<string, FakeGitHubUser>
  close(): Promise<void>
}

export const FAKE_GITHUB_CLIENT_ID = 'Iv1.testclient'
export const FAKE_GITHUB_CLIENT_SECRET = 'test-client-secret'

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))
  })
}

/** A GitHub stand-in: the OAuth authorize redirect, the code exchange, /user and /user/emails. */
export async function startFakeGitHub(): Promise<FakeGitHub> {
  const codes = new Map<string, FakeGitHubUser>()
  const tokens = new Map<string, FakeGitHubUser>()
  const fake: FakeGitHub = { url: '', user: null, codes, close: async () => {} }
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', fake.url)
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (req.method === 'GET' && url.pathname === '/login/oauth/authorize') {
      const back = new URL(url.searchParams.get('redirect_uri') ?? '')
      back.searchParams.set('state', url.searchParams.get('state') ?? '')
      if (url.searchParams.get('client_id') !== FAKE_GITHUB_CLIENT_ID || !fake.user) {
        back.searchParams.set('error', 'access_denied')
      } else {
        const code = randomUUID()
        codes.set(code, fake.user)
        back.searchParams.set('code', code)
      }
      res.writeHead(302, { location: back.toString() })
      res.end()
      return
    }
    if (req.method === 'POST' && url.pathname === '/login/oauth/access_token') {
      let raw = ''
      req.on('data', (chunk: Buffer) => (raw += chunk.toString()))
      req.on('end', () => {
        const body = JSON.parse(raw || '{}') as Record<string, string>
        const user = codes.get(body.code ?? '')
        codes.delete(body.code ?? '')
        if (!user || body.client_secret !== FAKE_GITHUB_CLIENT_SECRET || body.client_id !== FAKE_GITHUB_CLIENT_ID) {
          send(200, { error: 'bad_verification_code' })
          return
        }
        const token = randomUUID()
        tokens.set(token, user)
        send(200, { access_token: token, token_type: 'bearer', scope: 'read:user,user:email' })
      })
      return
    }
    const user = tokens.get((req.headers.authorization ?? '').replace(/^Bearer /, ''))
    if (!user) {
      send(401, { message: 'Bad credentials' })
    } else if (url.pathname === '/user') {
      send(200, { id: user.id, login: user.login, name: user.name ?? null })
    } else if (url.pathname === '/user/emails') {
      send(200, [
        ...(user.email ? [{ email: user.email, primary: true, verified: true }] : []),
        ...(user.otherEmails ?? []).map((entry) => ({ ...entry, primary: false }))
      ])
    } else {
      send(404, { message: 'Not Found' })
    }
  })
  fake.url = await listen(server)
  fake.close = () => new Promise((resolve) => server.close(() => resolve()))
  return fake
}

export function newSigningKey(): string {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return JSON.stringify({ ...privateKey.export({ format: 'jwk' }), kid: randomUUID(), alg: 'ES256' })
}

let bundled: Promise<string> | null = null

/** The Worker as one ES module, bundled the way wrangler does (esbuild). */
function bundle(): Promise<string> {
  bundled ??= build({
    entryPoints: [join(APP_DIR, 'src/index.ts')],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    mainFields: ['browser', 'module', 'main'],
    conditions: ['workerd', 'worker', 'browser'],
    write: false,
    logLevel: 'silent'
  }).then((result) => result.outputFiles[0]!.text)
  return bundled
}

export type LoginWorker = {
  url: string
  github: FakeGitHub
  db: D1Database
  close(): Promise<void>
}

export type LoginWorkerOptions = {
  allowedUsers?: string
  clientIds?: string
  signingKey?: string
  /** Leave GitHub unset, as before its secret exists. */
  withoutGitHub?: boolean
  /** The public origin, as deployed (https://login.<domain>); unset, each request's own origin. */
  issuer?: string
  /** Limits other than the deployed ones (scripts/rate-limits.mjs), by binding name. */
  rateLimits?: Partial<Record<(typeof RATE_LIMITS)[number]['name'], number>>
}

export async function startLoginWorker(options: LoginWorkerOptions = {}): Promise<LoginWorker> {
  const github = await startFakeGitHub()
  // Miniflare 5 takes its new option shape; the converter keeps the familiar one readable here.
  const mf = new Miniflare(
    convertV4MiniflareOptions({
    host: '127.0.0.1',
    port: 0,
    workers: [
      {
        name: 'blackfish-login',
        modules: true,
        script: await bundle(),
        compatibilityDate: '2026-11-01',
        compatibilityFlags: ['nodejs_compat'],
        d1Databases: ['DB'],
        ratelimits: Object.fromEntries(
          RATE_LIMITS.map(({ name, namespace_id, simple }) => [
            name,
            { namespace_id, simple: { ...simple, limit: options.rateLimits?.[name] ?? simple.limit } }
          ])
        ),
        bindings: {
          ISSUER: options.issuer ?? '',
          DESKTOP_CLIENT_IDS: options.clientIds ?? 'orca-desktop,orca-server',
          ALLOWED_GITHUB_USERS: options.allowedUsers ?? 'octo-owner',
          GITHUB_CLIENT_ID: options.withoutGitHub ? '' : FAKE_GITHUB_CLIENT_ID,
          GITHUB_CLIENT_SECRET: options.withoutGitHub ? '' : FAKE_GITHUB_CLIENT_SECRET,
          GITHUB_WEB_URL: github.url,
          GITHUB_API_URL: github.url,
          SIGNING_KEY: options.signingKey ?? newSigningKey()
        }
      }
    ]
    })
  )
  const url = (await mf.ready).origin
  const db = (await mf.getD1Database('DB')) as unknown as D1Database
  const migrations = join(APP_DIR, 'migrations')
  for (const file of readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()) {
    const sql = readFileSync(join(migrations, file), 'utf8').replace(/--.*$/gm, '')
    for (const statement of sql.split(';').map((part) => part.trim()).filter(Boolean)) {
      await db.prepare(statement).run()
    }
  }
  return {
    url,
    github,
    db,
    close: async () => {
      await mf.dispose()
      await github.close()
    }
  }
}

/** A token's claims when it verifies against the Worker's JWKS for `audience`; throws otherwise. */
export async function verifyToken(workerUrl: string, token: string, audience: string): Promise<Record<string, unknown>> {
  const { createRemoteJWKSet, jwtVerify } = await import('jose')
  const keys = createRemoteJWKSet(new URL(`${workerUrl}/.well-known/jwks.json`))
  const { payload } = await jwtVerify(token, keys, { issuer: workerUrl, audience, algorithms: ['ES256'] })
  return payload as Record<string, unknown>
}
