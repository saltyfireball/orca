import type { HostQueue } from './host-queue'

// Bindings and settings of the Blackfish connector Worker (docs/blackfish-cloud.md). Secrets are set
// with `wrangler secret put`, never in wrangler.jsonc.
export type Env = {
  DB: D1Database
  HOST_QUEUE: DurableObjectNamespace<HostQueue>
  // BAD-1918. Rate-limit bindings (scripts/rate-limits.mjs); absent, nothing is limited.
  IP_LIMIT?: RateLimit
  CONNECT_IP_LIMIT?: RateLimit
  HOST_LIMIT?: RateLimit
  HOOK_LIMIT?: RateLimit
  // Connector tokens from the Blackfish login service: ES256 JWTs with this issuer and audience, keys from
  // LOGIN_JWKS_URL. LOGIN_JWKS (an inline key set) is for local tests only.
  LOGIN_ISSUER: string
  LOGIN_JWKS_URL?: string
  LOGIN_JWKS?: string
  CONNECTOR_TOKEN_AUDIENCE: string
  // Secret: the operator's key for /admin (accounts, hosts and their keys, installations).
  ADMIN_TOKEN?: string
  // Secret: the GitHub App's webhook secret. Every installation of the one app shares it.
  GITHUB_WEBHOOK_SECRET?: string
  // The GitHub App's slug and its bot user's id: "@<slug>" is a mention, and the bot's own events
  // never start its rules.
  GITHUB_APP_SLUG?: string
  GITHUB_APP_BOT_USER_ID?: string
  // Secret: a Linear webhook's signing secret, for an organization whose installation row has none.
  LINEAR_WEBHOOK_SECRET?: string
  // Secret, optional: the Linear OAuth app's own webhook signing secret (its agent session events,
  // BAD-1927). Every organization that installed the app shares it.
  LINEAR_APP_WEBHOOK_SECRET?: string
  // Secret: the Slack app's signing secret.
  SLACK_SIGNING_SECRET?: string
  // How long a poll is held with nothing to hand out (ms, below the contract's poll timeout).
  POLL_HOLD_MS?: string
  // BAD-1893. Secret: 32 random bytes, base64url. Encrypts what the cloud keeps for a while (a
  // connect trip's verifier and sealed login, operators' posting tokens). Without it nothing that
  // needs it runs (connect, Linear and Slack replies).
  TOKEN_KEY?: string
  // The GitHub App: its id and private key (PEM) mint installation tokens that post replies; its
  // client id and secret sign a person in on a GitHub connect trip.
  GITHUB_APP_ID?: string
  GITHUB_APP_PRIVATE_KEY?: string
  GITHUB_APP_CLIENT_ID?: string
  GITHUB_APP_CLIENT_SECRET?: string
  // A Linear OAuth app (PKCE, no secret needed): a Linear connect trip signs the person in with it,
  // and the desktop refreshes the login it hands back with the client id alone.
  LINEAR_CLIENT_ID?: string
  // BAD-1927. Secret, optional: the same app's client secret, sent with PKCE when it installs as an
  // app user (actor=app) and when that token is refreshed.
  LINEAR_CLIENT_SECRET?: string
  // A Slack app's client id and secret: Sign in with Slack (OpenID Connect) on a Slack connect trip.
  SLACK_CLIENT_ID?: string
  SLACK_CLIENT_SECRET?: string
  // Where each source lives; unset, the real services. Local tests point them at a stand-in.
  GITHUB_WEB_URL?: string
  GITHUB_API_URL?: string
  LINEAR_WEB_URL?: string
  LINEAR_API_URL?: string
  SLACK_WEB_URL?: string
  SLACK_API_URL?: string
  // BAD-1918. How long a cloud-hosted webhook's calls and refusal counts are kept (ms); unset, 7 days.
  // Tests shorten it.
  WEBHOOK_KEEP_MS?: string
}

/** A source's base URL: the configured one (tests), else the real service. */
export function sourceUrl(env: Env, which: 'githubWeb' | 'githubApi' | 'linearWeb' | 'linearApi' | 'slackWeb' | 'slackApi'): string {
  const configured = {
    githubWeb: env.GITHUB_WEB_URL,
    githubApi: env.GITHUB_API_URL,
    linearWeb: env.LINEAR_WEB_URL,
    linearApi: env.LINEAR_API_URL,
    slackWeb: env.SLACK_WEB_URL,
    slackApi: env.SLACK_API_URL
  }[which]
  const real = {
    githubWeb: 'https://github.com',
    githubApi: 'https://api.github.com',
    linearWeb: 'https://linear.app',
    linearApi: 'https://api.linear.app',
    slackWeb: 'https://slack.com',
    slackApi: 'https://slack.com'
  }[which]
  return (configured || real).replace(/\/+$/, '')
}
