import type { HostQueue } from './host-queue'

// Bindings and settings of the Blackfish connector Worker (docs/blackfish-cloud.md). Secrets are set
// with `wrangler secret put`, never in wrangler.jsonc.
export type Env = {
  DB: D1Database
  HOST_QUEUE: DurableObjectNamespace<HostQueue>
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
  // Secret: the Slack app's signing secret.
  SLACK_SIGNING_SECRET?: string
  // How long a poll is held with nothing to hand out (ms, below the contract's poll timeout).
  POLL_HOLD_MS?: string
}
