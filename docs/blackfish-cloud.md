# Blackfish Cloud

Blackfish Cloud is the fork's own copy of the hosted services upstream Orca runs (sign-in, the phone
relay and push gateway, the connector, share links, feeds). Each service is a Cloudflare Worker under
`cloud/apps/blackfish-<name>` that speaks the wire contract the app already uses, so the app only
swaps base URLs. Services live at `https://<service>.<domain>`. The domain is configuration: this
repository never names the real one (the app gets it from a build define or a setting, the Workers
from the deploy environment). Docs and tests use `blackfish.example`.

Everything is multi-user from the start: an account is a GitHub user, and hosts belong to accounts.

## login.\<domain\>: accounts and tokens (BAD-1888)

`cloud/apps/blackfish-login`. Replaces upstream's `login.onorca.dev`.

### What it serves

Every endpoint `profile-cloud-auth-config.ts` names, in the shapes `profile-cloud-client.ts` reads:

| Route                                                                    | What                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /v1/desktop/auth/authorize`                                         | PKCE (S256) authorize. Only a known client id, and only a loopback `http://127.0.0.1:<port>/...` (or the hosted code page) as the return address; anything else is a page, never a redirect. Sends the person to GitHub. |
| `GET /v1/github/callback`                                                | GitHub's return: checks the allow-list, creates or updates the account, and sends a one-use code (5 minutes) back to the app.                                                                                            |
| `POST /v1/desktop/auth/session`                                          | Code + verifier + nonce + state + redirect address for a session: access token, refresh token, the cloud summary, no organizations, capabilities, and a wake token when the install id is given.                         |
| `POST /v1/desktop/auth/refresh`                                          | Rotates the refresh token. Refused as `401 invalid_refresh_token`, the one answer that signs the desktop out.                                                                                                            |
| `POST /v1/desktop/auth/capabilities`                                     | The cloud summary and capabilities (no flags yet).                                                                                                                                                                       |
| `POST /v1/desktop/auth/profile`                                          | A new cloud profile with its own session; needs the current refresh token.                                                                                                                                               |
| `POST /v1/desktop/auth/org`                                              | No teams yet: `404 org_not_found`.                                                                                                                                                                                       |
| `POST /v1/desktop/auth/logout`                                           | Revokes the sign-in.                                                                                                                                                                                                     |
| `POST /v1/desktop/auth/relay-token`                                      | A relay token for the host whose public key is sent (the host id must be the key's hash).                                                                                                                                |
| `POST /v1/desktop/auth/connector-token`                                  | A connector token and a wake token for the install id.                                                                                                                                                                   |
| `GET/POST /v1/desktop/account/deletion`                                  | Preview and delete (email typed back, current refresh token).                                                                                                                                                            |
| `GET /v1/desktop/auth/clients/<id>`                                      | The server sign-in probe.                                                                                                                                                                                                |
| `POST /v1/server-sign-in/requests[/poll\|/close]`, `GET /server-sign-in` | Server sign-in (approve in a browser): the host asks, a person opens the printed link, signs in with GitHub and approves; the host's poll gets a code only its PKCE verifier redeems.                                    |
| `GET /.well-known/jwks.json`, `GET /.well-known/openid-configuration`    | Public keys and discovery.                                                                                                                                                                                               |

Client ids: `orca-desktop` (the desktop) and `orca-server` (a server signing in through a browser
elsewhere), upstream's own, so the app needs no new ones (`DESKTOP_CLIENT_IDS`).

### Tokens

Every token is an ES256 JWT signed with the Worker secret `SIGNING_KEY` and checkable by anyone from
`https://login.<domain>/.well-known/jwks.json`, issuer `https://login.<domain>`. `sub` is the account
id (`acct_...`, opaque and stable, not the GitHub id), `github_id` the GitHub numeric id as a string,
`prof` the cloud profile.

| Token                                             | `aud`                      | `purpose`        | Other claims        | Lives  |
| ------------------------------------------------- | -------------------------- | ---------------- | ------------------- | ------ |
| Access (the desktop's Bearer for login and share) | `orca-login`, `orca-share` | `access`         | `sid` (the session) | 15 min |
| Relay                                             | `orca-relay`               | `host-control`   | `relayHostId`       | 1 h    |
| Connector                                         | `orca-connector`           | `connector`      | `mid` (install id)  | 1 h    |
| Connector wake                                    | `orca-connector-wake`      | `connector-wake` | `mid`               | 24 h   |

The relay and wake claims are exactly what upstream's verifiers read
(`cloud/apps/relay/src/authentication/relay-token-verifier.ts`, `cloud/apps/connector-wake/src/jwt.ts`),
so a Worker that reuses them only needs the JWKS URL and issuer. Login itself also checks that an
access token's session is not revoked, so a sign-out ends it at once; other Workers trust it until it
expires (15 minutes). A key rotation publishes the old public key in `PREVIOUS_PUBLIC_KEYS` until its
tokens have expired.

Refresh tokens are opaque, stored as SHA-256 only, rotate on every use and live 90 days. A spent one
used again within 60 seconds rotates again (a client that never saw the answer); later, it means the
token leaked, and the whole session is revoked.

### Accounts, hosts, allow-list

D1 (`migrations/`): `accounts` (one per GitHub user), `profiles`, `sessions` (a refresh-token family),
`refresh_tokens`, `auth_requests`, `auth_codes`, `hosts`, `server_sign_in_requests`. A host (a relay
host id, or an install id for the connector) belongs to the first account that asks for a token for
it; another account is refused (`403 host_owned_elsewhere`) until the host has been idle 30 days.
Deleting an account deletes its profiles, sessions, tokens and hosts.

`ALLOWED_GITHUB_USERS` decides who may sign in: GitHub logins or `id:<number>`, comma-separated, `*`
for anyone, empty for nobody. The deploy sets it to the owner's account until sign-ups open.

### Rate limits (BAD-1895)

Cloudflare rate-limit bindings, counted per Cloudflare location over 60-second windows (the list is
`scripts/rate-limits.mjs`; the deploy config and `wrangler.jsonc` carry it, and the tests check they
match):

| Binding            | Key                | Limit | Routes                                                                                                    |
| ------------------ | ------------------ | ----- | --------------------------------------------------------------------------------------------------------- |
| `SIGN_IN_IP_LIMIT` | `CF-Connecting-IP` | 30    | Browser steps: authorize, GitHub's return, the server sign-in pages and decision, the hosted code page.   |
| `TOKEN_IP_LIMIT`   | `CF-Connecting-IP` | 240   | API calls: code exchange, refresh, the signed-in routes, server sign-in requests, polls and close, probe. |
| `ACCOUNT_LIMIT`    | the account id     | 120   | Wherever the account is known: the signed-in routes, refresh, code exchange, GitHub's return.             |

Over a limit the answer is `429 {"error":"rate_limited"}` with `Retry-After: 60` (a page for browser
steps). Refresh and code exchange count the account before spending the token or code, so the retry
still works, and a 429 is never the `401 invalid_refresh_token` that signs the desktop out. Health,
discovery and the JWKS are not limited. Namespace ids 18951-18953 are account-wide; upstream's Workers
use 1000 and 1001.

### The phone's server sign-in

A phone approving a paired computer's server sign-in opens the link only on a site its own build
trusts: upstream's, and `https://login.<domain>` when the phone is built with
`EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN` (`EXPO_PUBLIC_BLACKFISH_CLOUD_PROVIDER` keeps it to one
provider). The computer never decides which site the phone trusts
(`mobile/src/bots/sharing/host-sign-in-sites.ts`, `orcaCloudSignInSites`).

### Deploy

`node scripts/deploy.mjs` (`--dry-run` to only build) generates the deployed config from the
environment, finds or creates the D1 database, applies the migrations and deploys:

- `BLACKFISH_CLOUD_DOMAIN`: the base domain; the route is the custom domain `login.<domain>`.
- `BLACKFISH_LOGIN_ALLOWED_USERS`: the allow-list.
- `BLACKFISH_LOGIN_GITHUB_CLIENT_ID`: the GitHub OAuth App's client id (its callback is
  `https://login.<domain>/v1/github/callback`).
- `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`: Workers Scripts and D1 edit on the account,
  Workers Routes and DNS edit on the zone.

Worker secrets, from stdin only: `SIGNING_KEY` (`node scripts/new-signing-key.mjs | pnpm exec wrangler
secret put SIGNING_KEY --name blackfish-login`) and `GITHUB_CLIENT_SECRET`. In Infisical:
`BLACKFISH_CLOUD_DOMAIN`, `BLACKFISH_LOGIN_GITHUB_CLIENT_ID`, `BLACKFISH_LOGIN_GITHUB_CLIENT_SECRET`,
`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` (one token for every Blackfish Worker).

Live check: `curl https://login.<domain>/health` answers `{"ok":true}` and
`/.well-known/jwks.json` one ES256 key; sign in from the app with the provider set to Blackfish.

### Tests

- `cloud/apps/blackfish-login/test/`: the Worker in workerd (Miniflare) with a local D1 holding the
  real migrations and a stand-in GitHub on 127.0.0.1: the browser leg, the code exchange (wrong
  verifier, nonce, address, reuse), the allow-list, refresh rotation and replay, logout, profiles,
  account deletion, relay and connector token claims and host ownership, server sign-in, and the
  deploy config.
- `test/rate-limit.test.ts`: the limits in workerd (429 per IP and per account, tokens kept).
- `src/main/fork/blackfish-cloud/blackfish-login-sign-in.test.ts`: the desktop's own code against
  that Worker, with the provider set to Blackfish: `connectCurrentOrcaProfile` through GitHub, `exchangeRelayAuthorization`,
  `desktopConnectorTokenMint`, `refreshOrcaCloudSession`, `signOutCurrentOrcaProfile`, and server
  sign-in (`probeOrcaServerSignIn`, `startServerSignInRequest`, `awaitServerSignInApproval`,
  `signInCurrentOrcaProfileWithCode`), and the phone's approval (the host's `OrcaServerSignIn`
  approve-in-browser flow against a Worker that names `https://login.blackfish.example`, the link
  checked with the phone's `host-sign-in-sites.ts`). It needs `cloud/` installed; without it, it is skipped locally
  and fails under CI.
- `fork-sync.yml` installs `cloud/` before Fork tests and runs the `@blackfish-cloud/*` packages'
  tests in its Blackfish Cloud tests step.

### In the app

With `forkCloudProvider` set to `blackfish`, `getOrcaCloudAuthConfig` signs in at
`https://login.<forkCloudDomain>` with client id `orca-desktop` (any build, whatever
`forkStablyCloudEnabled` says) and points the relay director at `https://relay.<domain>`; with no
domain, or the provider `none`, sign-in reads as not configured and nothing is called
(`src/main/fork/blackfish-cloud/blackfish-login-config.ts`). The wiring test runs with the provider
set to Blackfish and the domain `blackfish.example` routed to the local Worker.

## connector.\<domain\>: GitHub, Linear and Slack (BAD-1889, BAD-1893)

`cloud/apps/blackfish-connector` serves the connector contract (`cloud/packages/connector-contract`)
the desktop and orcad already speak; `cloud/apps/blackfish-connector/README.md` has the routes, the
source apps to create and the deploy. In short:

- **Hosts** sign in with the connector token from login (`sub`, `mid`, `github_id`) or an
  operator-issued host key. Each host's deliveries wait in its own Durable Object until it says done.
- **Who hears a workspace**: the account that owns the installation (a GitHub App installation's
  installer, or the account the operator links a Linear organization or Slack team to) and every
  account whose person proved on a connect trip that they belong there. Each gets the events as its
  own: its person there is the rules' owner, and only its hosts' bots answer.
- **Bot conversations**: a mention of the app (and a bot's handle) starts the bot's chat on its host
  and binds the thread to it; replies come back on `/v1/connector/replies` and are posted as the
  GitHub App, or with a Linear organization's or Slack team's posting token.
- **Connect trips**: GitHub (the GitHub App's user authorization, and its install page for added
  access), Linear (OAuth with PKCE; the person's login is sealed to the desktop's key, so the cloud
  holds only ciphertext until the redeem) and Slack (Sign in with Slack), back to the desktop's
  loopback with a one-time result. Links, state and default bots come from what the trips recorded.
- **Shares**: a bot's `sharedWith` from its host's hello, the teammate's list, accept, decline and
  held messages, the host's sealed offer and a phone's share credential (by hash only).

Secrets (Infisical names suggested for the deploy, set as Worker secrets of the same name without
the `BLACKFISH_CONNECTOR_` prefix): `ADMIN_TOKEN`, `TOKEN_KEY`, the GitHub App's `GITHUB_APP_ID`,
`GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` and
`GITHUB_WEBHOOK_SECRET`, `LINEAR_CLIENT_ID`, and the Slack app's `SLACK_CLIENT_ID`,
`SLACK_CLIENT_SECRET` and `SLACK_SIGNING_SECRET`. Live check: `curl https://connector.<domain>/health`
answers `{"ok":true,"service":"blackfish-connector"}`.
