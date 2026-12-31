// BAD-1893. Connect in one browser trip (connect-messages.ts): the desktop starts a trip for its
// account, the browser signs in at the source and comes back to /connect/<source>/callback here,
// and the result code the browser hands the desktop's loopback is redeemed for whom it proved.
// GitHub with addAccess goes on to the app's install page and back through /connect/github/setup.
// BAD-2304: what the browser proved waits sealed in the trip; only the redeem links and grants it.
import { z } from 'zod'
import {
  CONNECTOR_CONNECT_LOOPBACK_PATH,
  ConnectorConnectRedeemRequestSchema,
  ConnectorConnectStartRequestSchema,
  type ConnectorConnectRedeem
} from '../../../packages/connector-contract/src/connect-messages'
import { sameSecret } from './auth'
import { boxOpen, boxSeal, randomCode, sealConnectLogin } from './crypto'
import { accountName, installation, upsertInstallation, type HostIdentity } from './directory'
import { sourceUrl, type Env } from './env'
import { json, refuse } from './http'
import { appInstallCallback } from './linear-app'
import { GITHUB_LINK_WORKSPACE, grantAccess, link, setAccessScope } from './links'
import {
  authorizeUrl,
  configured,
  finish,
  gitHubInstallationsOf,
  pkceChallenge,
  type ConnectSource,
  type Proved
} from './providers'
import { ensureSchema } from './schema'

export const CONNECT_SOURCES: readonly ConnectSource[] = ['github', 'linear', 'slack']
const TRIP_MS = 10 * 60_000
// How long the page that names the account shows before it goes on to the desktop's loopback.
const FORWARD_SECONDS = 3
const GITHUB_LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/
const LABELS: Record<ConnectSource, string> = { github: 'GitHub', linear: 'Linear', slack: 'Slack' }

type Start = {
  redirectUri: string
  loopbackPort?: number
  loopbackNonce?: string
  switchAccount?: true
  loginKey?: string
  addAccess?: { workspace?: string }
  // Who gets the access, as the page after the sign-in names them.
  account?: string
}
type Proof = Pick<Proved, 'identity' | 'workspace' | 'installations' | 'teams'>
// setupCode: only the browser that signed in carries it through GitHub's install page.
type Secret = {
  verifier?: string
  userToken?: string
  setupCode?: string
  sealedLogin?: string
  proof?: Proof
}
type Outcome = Omit<ConnectorConnectRedeem, 'sealedLogin'> | { error: 'not_a_member' }

type Trip = {
  state: string
  accountId: string
  source: ConnectSource
  start: Start
  secret: Secret
  result: string | null
  outcome: Outcome | null
  used: boolean
  createdAt: number
}

async function readTrip(env: Env, column: 'state' | 'result', value: string): Promise<Trip | null> {
  await ensureSchema(env.DB)
  const row = await env.DB.prepare(`SELECT * FROM connect_trips WHERE ${column} = ?`)
    .bind(value)
    .first<{
      state: string
      account_id: string
      source: ConnectSource
      start: string
      secret: string | null
      result: string | null
      outcome: string | null
      used: number
      created_at: number
    }>()
  if (!row) {
    return null
  }
  const secret = row.secret ? await boxOpen(env.TOKEN_KEY!, row.secret) : null
  return {
    state: row.state,
    accountId: row.account_id,
    source: row.source,
    start: JSON.parse(row.start) as Start,
    secret: secret ? (JSON.parse(secret) as Secret) : {},
    result: row.result,
    outcome: row.outcome ? (JSON.parse(row.outcome) as Outcome) : null,
    used: row.used === 1,
    createdAt: row.created_at
  }
}

/** Moves an unfinished trip on, in one write; false when another browser finished it meanwhile. */
async function advance(
  env: Env,
  state: string,
  next: { outcome: Outcome; secret: Secret; result?: string }
): Promise<boolean> {
  const moved = await env.DB.prepare(
    'UPDATE connect_trips SET outcome = ?, secret = ?, result = ? WHERE state = ? AND result IS NULL'
  )
    .bind(
      JSON.stringify(next.outcome),
      await boxSeal(env.TOKEN_KEY!, JSON.stringify(next.secret)),
      next.result ?? null,
      state
    )
    .run()
  return (moved.meta.changes ?? 0) > 0
}

/** POST `${source}/connect`: a new trip for the caller's account, voiding its earlier one. */
export async function connectStart(
  env: Env,
  host: HostIdentity,
  source: ConnectSource,
  request: Request,
  body: unknown
): Promise<Response> {
  if (!configured(env, source)) {
    return refuse(404, 'not_found')
  }
  const parsed = ConnectorConnectStartRequestSchema.safeParse(body)
  if (!parsed.success) {
    return refuse(400, 'invalid_request')
  }
  const workspace = parsed.data.addAccess?.workspace
  if (workspace !== undefined && !GITHUB_LOGIN.test(workspace)) {
    return refuse(400, 'invalid_request')
  }
  await ensureSchema(env.DB)
  const state = randomCode()
  const verifier = randomCode()
  const account = host.githubLogin ?? host.email ?? (await accountName(env.DB, host.accountId))
  const start: Start = {
    redirectUri: `${new URL(request.url).origin}/connect/${source}/callback`,
    ...(parsed.data.loopbackPort !== undefined
      ? { loopbackPort: parsed.data.loopbackPort, loopbackNonce: parsed.data.loopbackNonce! }
      : {}),
    ...(parsed.data.switchAccount ? { switchAccount: true as const } : {}),
    ...(parsed.data.loginKey && source === 'linear' ? { loginKey: parsed.data.loginKey } : {}),
    ...(parsed.data.addAccess && source === 'github' ? { addAccess: parsed.data.addAccess } : {}),
    ...(account ? { account } : {})
  }
  const now = Date.now()
  await env.DB.batch([
    env.DB.prepare(
      'DELETE FROM connect_trips WHERE (account_id = ? AND source = ? AND used = 0) OR created_at < ?'
    ).bind(host.accountId, source, now - 24 * 60 * 60_000),
    env.DB.prepare(
      'INSERT INTO connect_trips (state, account_id, source, start, secret, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(
      state,
      host.accountId,
      source,
      JSON.stringify(start),
      await boxSeal(env.TOKEN_KEY!, JSON.stringify({ verifier } satisfies Secret)),
      now
    )
  ])
  return json({
    authorizeUrl: authorizeUrl(env, source, {
      state,
      redirectUri: start.redirectUri,
      switchAccount: start.switchAccount === true,
      challenge: await pkceChallenge(verifier)
    })
  })
}

/** POST `${source}/connect/redeem`: links whom the trip proved, once, to the account that started it. */
export async function connectRedeem(
  env: Env,
  host: HostIdentity,
  source: ConnectSource,
  body: unknown
): Promise<Response> {
  if (!configured(env, source)) {
    return refuse(404, 'not_found')
  }
  const parsed = ConnectorConnectRedeemRequestSchema.safeParse(body)
  if (!parsed.success) {
    return refuse(400, 'invalid_request')
  }
  const trip = await readTrip(env, 'result', parsed.data.result)
  if (
    !trip ||
    trip.source !== source ||
    trip.used ||
    !trip.outcome ||
    Date.now() - trip.createdAt > TRIP_MS
  ) {
    return refuse(409, 'expired')
  }
  if (trip.accountId !== host.accountId) {
    return refuse(409, 'wrong_account')
  }
  // Spent once: a second redeem of the same code answers expired.
  const spent = await env.DB.prepare(
    'UPDATE connect_trips SET used = 1, secret = NULL WHERE state = ? AND used = 0'
  )
    .bind(trip.state)
    .run()
  if ((spent.meta.changes ?? 0) === 0) {
    return refuse(409, 'expired')
  }
  if ('error' in trip.outcome) {
    return refuse(409, trip.outcome.error)
  }
  // A trip finished before BAD-2304 was deployed holds no proof: it was recorded at the sign-in.
  if (trip.secret.proof) {
    await record(env, trip, trip.secret.proof)
  }
  return json({
    ...trip.outcome,
    ...(trip.secret.sealedLogin ? { sealedLogin: trip.secret.sealedLogin } : {})
  })
}

function page(
  title: string,
  text: string,
  link?: { href: string; label: string; forward?: true },
  status = 200
): Response {
  const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
  const body = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">${
    link?.forward
      ? `<meta http-equiv="refresh" content="${FORWARD_SECONDS};url=${escape(link.href)}">`
      : ''
  }<title>${escape(title)}</title></head>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1 style="font-size:1.4rem">${escape(title)}</h1><p>${escape(text)}</p>${
    link
      ? `<p><a href="${escape(link.href)}" style="font-size:1.1rem">${escape(link.label)}</a></p>`
      : ''
  }</body></html>`
  return new Response(body, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer'
    }
  })
}

const expiredPage = () =>
  page('This sign-in has expired', 'Return to Orca and start again.', undefined, 410)

async function complete(env: Env, trip: Trip, outcome: Outcome, secret: Secret): Promise<Response> {
  const result = randomCode()
  if (!(await advance(env, trip.state, { outcome, secret, result }))) {
    return expiredPage()
  }
  const title = `Signed in to ${LABELS[trip.source]}`
  const who = trip.start.account
    ? `The Blackfish account ${trip.start.account}`
    : 'The Blackfish account that started this sign-in'
  const text = `${who} will get this access once Orca finishes connecting. If you did not start this in Orca yourself, close this page and nothing is connected.`
  if (trip.start.loopbackPort !== undefined && trip.start.loopbackNonce) {
    const back = new URL(
      `http://127.0.0.1:${trip.start.loopbackPort}${CONNECTOR_CONNECT_LOOPBACK_PATH}`
    )
    back.searchParams.set('r', result)
    back.searchParams.set('n', trip.start.loopbackNonce)
    if ('error' in outcome) {
      return new Response(null, {
        status: 302,
        headers: {
          location: back.toString(),
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer'
        }
      })
    }
    return page(title, text, { href: back.toString(), label: 'Continue to Orca', forward: true })
  }
  return page(
    title,
    'error' in outcome
      ? 'Open Orca to finish connecting.'
      : `Open Orca to finish connecting. ${text}`,
    {
      href: `orca://${trip.source}/link?t=${encodeURIComponent(result)}`,
      label: 'Open Orca'
    }
  )
}

/** Links the person and records the workspaces the trip proved: only for a redeem (BAD-2304). */
async function record(env: Env, trip: Trip, proved: Proof): Promise<void> {
  const { identity } = proved
  if (trip.source === 'github') {
    await link(env.DB, {
      accountId: trip.accountId,
      source: 'github',
      workspaceId: GITHUB_LINK_WORKSPACE,
      workspaceName: '',
      urlKey: '',
      userId: identity.userId,
      name: identity.handle
    })
    for (const row of proved.installations ?? []) {
      await upsertInstallation(env.DB, {
        source: 'github',
        workspaceId: row.id,
        workspaceName: row.login
      })
      await grantAccess(env.DB, trip.accountId, 'github', row.id, identity.userId)
      await setAccessScope(env.DB, trip.accountId, 'github', row.id, row.repos)
    }
    return
  }
  const workspace = proved.workspace!
  await link(env.DB, {
    accountId: trip.accountId,
    source: trip.source,
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    urlKey: workspace.urlKey,
    userId: identity.userId,
    name: identity.handle
  })
  await grantAccess(env.DB, trip.accountId, trip.source, workspace.id, identity.userId)
  if (trip.source === 'linear') {
    await setAccessScope(env.DB, trip.accountId, 'linear', workspace.id, proved.teams ?? [])
  }
}

/** The browser's return from the source's sign-in. */
export async function connectCallback(
  env: Env,
  source: ConnectSource,
  url: URL
): Promise<Response> {
  if (!configured(env, source)) {
    return page('Not available', 'This sign-in is not set up here.', undefined, 404)
  }
  if (source === 'linear') {
    // BAD-1927: the Linear app's one redirect URI also brings back an app-user install link.
    const installed = await appInstallCallback(env, url)
    if (installed) {
      return page(installed.title, installed.text, undefined, installed.status)
    }
  }
  const state = url.searchParams.get('state') ?? ''
  const trip = state ? await readTrip(env, 'state', state) : null
  if (
    !trip ||
    trip.source !== source ||
    trip.result !== null ||
    Date.now() - trip.createdAt > TRIP_MS
  ) {
    return expiredPage()
  }
  const code = url.searchParams.get('code')
  if (!code) {
    return page(
      'Sign-in cancelled',
      `${LABELS[source]} did not sign you in. Return to Orca and try again.`
    )
  }
  const proved = await finish(env, source, {
    code,
    redirectUri: trip.start.redirectUri,
    verifier: trip.secret.verifier ?? ''
  })
  if (proved.notMember) {
    return complete(env, trip, { error: 'not_a_member' }, {})
  }
  const proof: Proof = {
    identity: proved.identity,
    ...(proved.workspace ? { workspace: proved.workspace } : {}),
    ...(proved.installations ? { installations: proved.installations } : {}),
    ...(proved.teams ? { teams: proved.teams } : {})
  }
  const base = {
    identity: proved.identity,
    ...(proved.workspace ? { workspace: proved.workspace } : {})
  }
  if (source === 'github') {
    const wanted = trip.start.addAccess?.workspace?.toLowerCase()
    const reached = (proved.installations ?? []).some(
      (row) => wanted === undefined || row.login.toLowerCase() === wanted
    )
    if (trip.start.addAccess && (!reached || wanted === undefined)) {
      // On to the app's install page; GitHub sends the browser to /connect/github/setup after it.
      const setupCode = randomCode()
      if (
        !(await advance(env, trip.state, {
          outcome: { ...base, install: 'none' },
          secret: { userToken: proved.userToken!, setupCode, proof }
        }))
      ) {
        return expiredPage()
      }
      const slug = env.GITHUB_APP_SLUG ?? ''
      const install = new URL(
        `${sourceUrl(env, 'githubWeb')}/apps/${encodeURIComponent(slug)}/installations/new`
      )
      install.searchParams.set('state', `${trip.state}.${setupCode}`)
      return new Response(null, {
        status: 302,
        headers: { location: install.toString(), 'cache-control': 'no-store' }
      })
    }
    return complete(env, trip, { ...base, install: reached ? 'installed' : 'none' }, { proof })
  }
  if (source === 'linear') {
    const workspace = proved.workspace!
    const installed = (await installation(env.DB, 'linear', workspace.id)) !== null
    const sealedLogin =
      trip.start.loginKey && proved.login
        ? await sealConnectLogin(trip.start.loginKey, proved.login)
        : undefined
    return complete(
      env,
      trip,
      { ...base, install: installed ? 'installed' : 'needs_admin' },
      { proof, ...(sealedLogin ? { sealedLogin } : {}) }
    )
  }
  return complete(env, trip, { ...base, install: 'none' }, { proof })
}

const SetupQuery = z.object({
  state: z.string().min(1),
  setup_action: z.string().optional(),
  installation_id: z
    .string()
    .regex(/^[1-9][0-9]{0,19}$/)
    .optional()
})

/** GitHub's return from the app's install page (the app's Setup URL), on a trip that added access. */
export async function gitHubSetup(env: Env, url: URL): Promise<Response> {
  if (!configured(env, 'github')) {
    return page('Not available', 'This sign-in is not set up here.', undefined, 404)
  }
  if (!url.searchParams.get('state')) {
    // An install or update made on GitHub's own pages, not on a trip from Orca: GitHub sends no state.
    // The installation itself arrives as the app's `installation` webhook, which records its owner, so
    // this page only says where to go next and trusts nothing in the query.
    return page(
      'Installed on GitHub',
      'Return to Orca and connect GitHub in Settings to use it there.'
    )
  }
  const query = SetupQuery.safeParse(Object.fromEntries(url.searchParams))
  const [state = '', setupCode = ''] = query.success ? query.data.state.split('.') : []
  const trip = query.success ? await readTrip(env, 'state', state) : null
  if (
    !query.success ||
    !trip ||
    trip.source !== 'github' ||
    trip.result !== null ||
    !trip.outcome ||
    'error' in trip.outcome ||
    Date.now() - trip.createdAt > TRIP_MS
  ) {
    return expiredPage()
  }
  const { userToken, proof } = trip.secret
  if (
    !userToken ||
    !proof ||
    !trip.secret.setupCode ||
    !sameSecret(setupCode, trip.secret.setupCode)
  ) {
    return expiredPage()
  }
  // Only what the person's own token can see counts as theirs.
  const installations = await gitHubInstallationsOf(env, userToken)
  const installed =
    query.data.installation_id !== undefined &&
    installations.some((row) => row.id === query.data.installation_id)
  const install =
    query.data.setup_action === 'request' ? 'requested' : installed ? 'installed' : 'none'
  return complete(env, trip, { ...trip.outcome, install }, { proof: { ...proof, installations } })
}
