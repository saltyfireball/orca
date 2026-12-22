# Blackfish Cloud

Blackfish Cloud is the fork's own copy of the hosted services upstream Orca runs (sign-in, the phone
relay and push gateway, the connector, share links, feeds). Each service is a Cloudflare Worker under
`cloud/apps/blackfish-<name>` that speaks the wire contract the app already uses, so the app only
swaps base URLs. Services live at `https://<service>.<domain>`. The domain is configuration: this
repository never names the real one (the app gets it from a build define or a setting, the Workers
from the deploy environment). Docs and tests use `blackfish.example`.

Everything is multi-user from the start: an account is a GitHub user, and hosts belong to accounts.

## Choosing a provider (BAD-1887)

One setting picks who hosts every service: `forkCloudProvider`, one of

- `orca`: upstream Orca's hosts (`login.onorca.dev`, `relay.onorca.dev`, `push.onorca.dev`,
  `connector.orca.dev`, `share.onorca.dev`, `orca.dev` for feeds), exactly as the stock app.
- `blackfish`: Blackfish Cloud's hosts, `https://<service>.<domain>`.
- `none`: no hosted service is called. Direct phone pairing (LAN, Tailscale, any VPN) keeps working.

An unset `forkCloudProvider` falls back to the older `forkStablyCloudEnabled` (true is `orca`,
false is `none`), then to the build default: `ORCA_FORK_CLOUD_PROVIDER_DEFAULT` (`orca`,
`blackfish` or `none`) when the build names one, else `ORCA_FORK_STABLY_CLOUD_DEFAULT=on` for
`orca`, else `none`. Released fork builds set `ORCA_FORK_STABLY_CLOUD_DEFAULT=on`, so a new install
starts on `orca` and an existing one keeps what it saved.

A new user picks Blackfish in Settings > Blackfish > Remote servers > Cloud services, or on a server
with `orca settings set forkCloudProvider blackfish --environment <name>`, then signs in with GitHub
at `login.<domain>`. Switching back is the same setting. Services already running (relay, connector,
push) move at the next launch; new requests follow at once.

A paired server has its own `forkCloudProvider` (BAD-1944). It reports the provider it uses in
`orcaAccount.status`; when that is not the computer's, Sign in on that server (a bot's Connectors
notice, setup dialogs, Settings > Mobile, a server bot's Share dialog) says the two are on different
clouds and offers "Use <cloud> on <server>", which sets the server's provider. The Share dialog of a
bot on a server signs that server in, never the computer.

A sign-in's tokens go only to the sign-in service that issued them (BAD-1972). The relay and the
connector keep the provider they started with until the next launch; until then they get no session
from the other provider, instead of sending it to their old login, whose refusal of a token it never
issued used to sign the person out minutes after each sign-in.

A switch keeps the bots' connectors (BAD-1908). Signing in on the new provider is taken as the same
person: their bots' Slack, Linear and GitHub links stay, each keeps the account it was made under,
and the bots' hello lists them to the new provider's connector. A workspace that connector does not
serve yet (no Slack app on a fresh Blackfish, say) keeps its link as saved until it does. The app records the person's account on each provider
per Orca profile (`fork-cloud-accounts.json`), so switching back works the same way, and another
account on the same provider is still refused while the links exist.

## Services and hostnames

| Service    | Host                         | Worker                | Contract it implements                                                                                                               | Override setting                |
| ---------- | ---------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- |
| Sign-in    | `https://login.<domain>`     | `blackfish-login`     | the desktop sign-in endpoints in `profile-cloud-auth-config.ts`, plus OIDC discovery and JWKS (below)                                | `forkCloudLoginUrl`             |
| Connector  | `https://connector.<domain>` | `blackfish-connector` | `cloud/packages/connector-contract`                                                                                                  | `forkCloudConnectorUrl`         |
| Share      | `https://share.<domain>`     | `blackfish-share`     | the artifact API in `src/main/artifacts` (artifacts, skill and bot share links)                                                      | `forkCloudShareUrl`             |
| Push       | `https://push.<domain>`      | `blackfish-push`      | `cloud/packages/push-contract`                                                                                                       | `forkCloudPushUrl`              |
| Relay      | `https://relay.<domain>`     | `blackfish-relay`     | `cloud/packages/relay-contract` (director)                                                                                           | `forkCloudRelayUrl`             |
| Relay cell | `relay-cell.<domain>`        | `blackfish-relay`     | `cloud/packages/relay-contract` (cell; a second route on the relay Worker, which cannot share the director's host)                   | none; the director hands it out |
| Feeds      | `https://feeds.<domain>`     | `blackfish-share`     | `/whats-new/nudge.json`, `/whats-new/changelog.json`, `/plugins/stats.json`, `/plugins/kill-list.json`, the same paths as `orca.dev` | `forkCloudFeedsUrl`             |

Region probe hosts for the relay, if they come, go under `*.relay.<domain>`.

The feeds host serves `/plugins/kill-list.json` as Blackfish's own entries
(`feeds/plugins/kill-list.json`) plus upstream's live list from `orca.dev`, dated by the newer, so a
plugin upstream revokes is revoked on the Blackfish provider too (BAD-1914).

## The domain

Every Blackfish host is `<service>.<domain>`. The domain is configuration in three places:

- **The app.** The build define `BLACKFISH_CLOUD_DOMAIN` (fork-sync reads it from the repository
  Actions secret of the same name; `config/build-plugins/fork-build-defines.ts` for the app and
  `config/scripts/fork/stably-cloud-define.mjs` for orcad), or the setting `forkCloudDomain`, which
  wins, so a user or a self-hoster can point an installed app at a domain. With neither, the
  provider `blackfish` reads as not configured: the app says so and calls nothing.
- **The Workers.** Each Worker gets it at deploy time from `BLACKFISH_CLOUD_DOMAIN`; a Worker that
  needs it at run time takes it as a var the deploy sets.
- **Tests and docs** use `example.test` or `blackfish.example`.

The service names are listed in `FORK_CLOUD_SERVICES` in `src/shared/fork/stably-cloud.ts` (the
app) and `BLACKFISH_SERVICES` in `cloud/packages/blackfish-worker-kit/src/hosts.ts` (the Workers); a
test keeps them equal. The per-service override settings are for a copy whose services do not share
one domain: each takes an https origin and is read only with the provider `blackfish` and a domain.

## How the app reads the addresses

`forkCloudServiceUrl(service)` in `src/main/fork/stably-cloud/stably-cloud-source.ts` gives a
service's base URL for the provider, null when the provider is off or has no domain;
`requireForkCloudServiceUrl(service)` throws instead. The connector and the push gateway read it
directly; sign-in and the relay director through `blackfish-login-config.ts` (BAD-1888); share
links and the feeds through `blackfish-share-hosts.ts` (BAD-1890), which keeps upstream's addresses
for Orca and adds the Blackfish share host to the artifact allow-list only while Blackfish is
chosen. `stably-cloud-hosts.test.ts` fails when a main-process file outside those names an upstream
host.

Outside the main process (BAD-1895): the phone opens a server sign-in page only on a site its own
build trusts (upstream's, and `login.<domain>` when built with `EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN`;
see "The phone's server sign-in" below), and the renderer writes, parses and shows skill and bot
share links on the provider's share host (`src/shared/fork/share-link-origin.ts`,
`useForkShareLinks`; `app.orca.dev` for Orca, as before).

## Identity, in short

`login.<domain>` signs people in with GitHub (the only upstream identity) and mints the relay and
connector tokens the app already asks for, as ES256 JWTs checkable from its JWKS. An account is a
GitHub user; hosts belong to accounts; no Worker assumes a single owner. Every Worker checks bearer
tokens with `verifyBearer` from `cloud/packages/blackfish-worker-kit` (signature against the JWKS,
issuer, audience, expiry, purpose, a subject); its 401 carries a fixed reason word, never token
content. The details are in the login section below.

## login.\<domain\>: accounts and tokens (BAD-1888)

`cloud/apps/blackfish-login`. Replaces upstream's `login.onorca.dev`.

### What it serves

Every endpoint `profile-cloud-auth-config.ts` names, in the shapes `profile-cloud-client.ts` reads:

| Route                                                                    | What                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/desktop/auth/authorize`                                         | PKCE (S256) authorize. Only a known client id, and only a loopback `http://127.0.0.1:<port>/...` (or the hosted code page) as the return address; anything else is a page, never a redirect. Sends the person to GitHub.                                                                                                      |
| `GET /v1/github/callback`                                                | GitHub's return: checks the allow-list, creates or updates the account, and sends a one-use code (5 minutes) back to the app.                                                                                                                                                                                                 |
| `POST /v1/desktop/auth/session`                                          | Code + verifier + nonce + state + redirect address for a session: access token, refresh token, the cloud summary, no organizations, capabilities, and a wake token when the install id is given.                                                                                                                              |
| `POST /v1/desktop/auth/refresh`                                          | Rotates the refresh token. Refused as `401 invalid_refresh_token`, the one answer that signs the desktop out.                                                                                                                                                                                                                 |
| `POST /v1/desktop/auth/capabilities`                                     | The cloud summary and capabilities: `relay.use` for every account (BAD-1930), no team flags.                                                                                                                                                                                                                                  |
| `POST /v1/desktop/auth/profile`                                          | A new cloud profile with its own session; needs the current refresh token.                                                                                                                                                                                                                                                    |
| `POST /v1/desktop/auth/org`                                              | No teams yet: `404 org_not_found`.                                                                                                                                                                                                                                                                                            |
| `POST /v1/desktop/auth/logout`                                           | Revokes the sign-in.                                                                                                                                                                                                                                                                                                          |
| `POST /v1/desktop/auth/relay-token`                                      | A relay token for the host whose public key is sent (the host id must be the key's hash), only with a proof of its private key: `428 host_proof_required` hands out a challenge first (BAD-1925).                                                                                                                             |
| `POST /v1/desktop/auth/connector-token`                                  | A connector token and a wake token for the install id.                                                                                                                                                                                                                                                                        |
| `GET/POST /v1/desktop/account/deletion`                                  | Preview and delete (email typed back, current refresh token).                                                                                                                                                                                                                                                                 |
| `GET /v1/desktop/auth/clients/<id>`                                      | The server sign-in probe.                                                                                                                                                                                                                                                                                                     |
| `POST /v1/server-sign-in/requests[/poll\|/close]`, `GET /server-sign-in` | Server sign-in (approve in a browser): the host asks, a person opens the printed link, signs in with GitHub and approves; the host's poll gets a code only its PKCE verifier redeems.                                                                                                                                         |
| `GET /.well-known/jwks.json`, `GET /.well-known/openid-configuration`    | Public keys and discovery.                                                                                                                                                                                                                                                                                                    |
| `POST /v1/invites`, `GET /v1/invites`, `POST /v1/invites/revoke`         | An owner's sign-in invites (BAD-1957, "Invites" below): make one, list them, revoke one by id or every one naming a person.                                                                                                                                                                                                   |
| `POST /v1/machines/release`                                              | An owner drops an install's connector claim (BAD-2003); the next proven claim takes the id. An owner's proven claim also takes an install a non-owner holds, and an owner's sign-in binds its own new install id at once (BAD-2048). The desktop calls it from Settings' Release an install and `orca cloud release-install`. |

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

### Capabilities (BAD-1930)

The session, refresh and capabilities answers carry `flags: {"relay.use": true, "bots.teamSharing": true}` for every account.
The desktop counts Orca Relay as included only when `relay.use` is true
(`relay-auth-context.ts`); with no flags a signed-in Blackfish account was refused as "isn't
included with this account" and Relay pairing showed no code. Blackfish Relay is our own service, so
everyone who signs in gets it. `bots.teamSharing` (BAD-1957) is what the desktop reads to offer
Share with teammates on a bot (`team-sharing-switch.ts`); the connector Worker serves shares, and
only admitted accounts (owners and the invited) sign in, so every account gets it. A desktop signed
in before the flag picks it up at its next session refresh (access tokens live 15 minutes) or launch,
with no new sign-in. No team flags (`team_settings` and the rest) and no organizations are sent:
there are no teams.

### Accounts, hosts, allow-list

D1 (`migrations/`): `accounts` (one per GitHub user), `profiles`, `sessions` (a refresh-token family),
`refresh_tokens`, `auth_requests`, `auth_codes`, `hosts`, `server_sign_in_requests`, `login_invites`. A host (a relay
host id, or an install id for the connector) belongs to the first account that asks for a token for
it; another account is refused (`403 host_owned_elsewhere`) until the host has been idle 30 days.
Deleting an account deletes its profiles, sessions, tokens, hosts and the invites it made.

A relay host is claimed only by a caller that holds its private key (BAD-1925): knowing a host's
public key is not enough to take it first. A relay token request without `hostProof` is answered
`428 host_proof_required` with a challenge (`nonce`, a throwaway X25519 `serverPublicKeyB64`,
`expiresAt`), kept in `relay_host_challenges` for two minutes, one use, bound to the account and
relay host id. The host answers with `hostProof: { nonce, proof }`, where `proof` is
base64url(HMAC-SHA256(X25519(host secret key, serverPublicKey), "blackfish-relay-host-proof/v1\n"

- nonce + "\n" + relayHostId)); a wrong, spent, expired or another account's answer is
  `403 host_proof_invalid`. The host key is a box (X25519) key and signs nothing, so the proof is a key
  agreement. The desktop answers in `exchangeRelayAuthorization` through
  `src/main/fork/blackfish-cloud/relay-host-proof.ts`; a desktop older than that change cannot get a
  relay token from a Worker that has it.

`ALLOWED_GITHUB_USERS` names the owners: GitHub logins or `id:<number>`, comma-separated, `*` for
anyone, empty for nobody. The deploy sets it from `BLACKFISH_LOGIN_ALLOWED_USERS`. Anyone else gets in
only by an owner's invite (below).

### Invites (BAD-1957)

Blackfish Cloud stays closed to strangers, but anyone an owner invites, or shares a bot with, signs in
with no allow-list edit.

- **Owners.** An account the allow-list names itself (its login or `id:<number>`; `*` makes nobody an
  owner) may create, list and revoke invites. Anyone else's calls are `403 not_an_owner`.
- **An invite** (D1 `login_invites`, `migrations/0003_login_invites.sql`) names the person as a
  GitHub login (stored lowercased; a leading `@` is dropped), `id:<number>`, or an email. It records
  who made it, why (`manual`, or `bot-share` with the bot id as `source_ref`), when, when it expires
  (30 days by default, 1 to 365), and when it was accepted (with the GitHub id and account) or revoked.
  The same person asked again by the same owner for the same reason gets the live invite back. At most
  500 live invites per owner (`409 too_many_invites`).
- **At GitHub's return** a person not on the allow-list is admitted when an unexpired, unrevoked
  invite names their login, their numeric id, or any email the GitHub emails API says is verified
  (the app already asks `user:email`; an unverified address never matches). Admission marks every
  matching invite accepted and records the account. An accepted invite keeps them admitted after its
  expiry, until it is revoked.
- **Revoking** an invite by id, or every live one of the owner's naming a person
  (`{"invitee": ...}`), revokes every session of an account that used it, unless the allow-list names
  that account or another of its invites is still live: they are signed out at their next refresh (access
  tokens from other Workers last up to 15 minutes) and cannot sign in again.
- **Strangers** still get "Not open yet", which now says to ask the person who uses Blackfish to
  invite their GitHub name or email, then sign in again.
- **Rate limits.** The invite routes are API routes: `TOKEN_IP_LIMIT` per address and `ACCOUNT_LIMIT`
  per account, like the other signed-in routes.

In the app (provider Blackfish, signed in as an owner):

- **Bot sharing.** Adding a person to a bot's share list (`bots.teamShares.add`, the Share dialog's
  "Add people" by email) creates a `bot-share` invite for that email with the bot id; removing them
  (`bots.teamShares.remove`) or deleting the bot revokes it. The host keeps each bot's invites equal
  to its share list (`src/main/fork/blackfish-cloud/login-invites.ts`), as the host's own signed-in
  account, the call a share's invite email already uses (`runtime.botCloudAuth`). The person's other
  invites (another bot's, a manual one) are untouched. A host that is not on Blackfish, signed out,
  or not an owner calls nothing or logs the refusal; the share stands either way. A person shared
  with by GitHub username (BAD-1987) gets a `login` invite instead, kept after their share resolves
  to their account, so a later sync never revokes the invite they signed in by.
- **Settings.** Settings > Account and cloud, with the provider Blackfish, shows "Invite someone" (a GitHub name or email) and the open invites with Revoke, and "Release an install" (an install id; BAD-2048).
- **CLI.** `orca cloud invite add <github-login|id:<n>|email>`, `orca cloud invite list`,
  `orca cloud invite revoke <inv_id|person>` (`--json`, `--environment`), through the host methods
  `fork.cloudInvites.add|list|revoke`, which a bot's teammate is refused; `orca cloud release-install
  <install-id>` (`fork.cloudInvites.releaseInstall`, BAD-2048) drops an install's claim.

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

### Where the server sign-in code shows

The approval page shows the request's code and asks the person to go on only if the same code shows
where they started the sign-in (BAD-1949). A server is often started from the Blackfish app (Sign in
on <server> in a bot's Connectors notice or a server bot's Share dialog), and a headless server has
no screen, so the page names the app first and the terminal second, and says to deny a code seen
nowhere. In the app the code is set off in the waiting line, and the Share dialog gives that line a
row of its own. The code is what ties the page to the sign-in the person started: someone who starts
a sign-in on their own machine and sends the link gets a code the person sees nowhere.

### Deploy

`node scripts/deploy.mjs` (`--dry-run` to only build) generates the deployed config from the
environment, finds or creates the D1 database, applies the migrations and deploys:

- `BLACKFISH_CLOUD_DOMAIN`: the base domain; the route is the custom domain `login.<domain>`.
- `BLACKFISH_LOGIN_ALLOWED_USERS`: the allow-list (the owners).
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
- `test/invites.test.ts` (BAD-1957): invites in workerd: by login, id and any verified email, one
  person refused another's invite (their unverified copy of its email too) while it stays theirs, an
  unverified email, expired and revoked invites refused, an accepted invite kept past its expiry
  until revoked (which signs the person out), a non-owner refused, the account rate limit, and an
  invited account's `bots.teamSharing`.
- `src/main/fork/blackfish-cloud/blackfish-login-invites.test.ts` (BAD-1957): the desktop's real
  wiring: the owner signs in with `connectCurrentOrcaProfile`, the real `bots.teamShares.add` makes the
  invite, the person signs in through GitHub, `fork.cloudInvites.list` shows it accepted, and
  `bots.teamShares.remove` revokes it and signs them out; a deleted bot revokes its invites and keeps
  a manual one; the provider `none` calls nothing.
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

## connector.\<domain\>: GitHub, Linear and Slack (BAD-1889, BAD-1893, BAD-1896)

`cloud/apps/blackfish-connector` serves the connector contract (`cloud/packages/connector-contract`)
the desktop and orcad already speak; `cloud/apps/blackfish-connector/README.md` has the routes, the
source apps to create and the deploy. In short:

- **Hosts** sign in with the connector token from login (`sub`, `mid`, `github_id`) or an
  operator-issued host key. Each host's deliveries wait in its own Durable Object until it says done.
- **Who hears a workspace**: the account that owns the installation (a GitHub App installation's
  installer, or the account the operator links a Linear organization or Slack team to) and every
  account whose person proved on a connect trip that they belong there. Each gets the events as its
  own: its person there is the rules' owner, and only its hosts' bots answer. An account that does
  not own the installation gets only the events in places its person sees (BAD-1917).
- **Limits (BAD-1918)**: Cloudflare rate-limit bindings on every route but `/health`
  (`scripts/rate-limits.mjs`, namespace ids 18961-18964): `IP_LIMIT` 1200 a minute per address and
  route group, `CONNECT_IP_LIMIT` 120 for the connect pages, `HOST_LIMIT` 600 per host and
  `HOOK_LIMIT` 120 per cloud-hosted webhook, each answered `429 {"error":"rate_limited"}` with
  `Retry-After: 60`. Login tokens are checked by the worker kit's `verifyToken` (exp and sub
  required) and kept checked no longer than their expiry; a host key is looked up on every request.
  Webhook ingress refuses a missing or malformed signature before reading the body and reads at most
  1 MB (Linear, Slack) or 25 MB (GitHub). Stored webhook calls and refusal counts are dropped after
  7 days, and past 100 settled calls per hook, on each call and by an hourly cron.
- **Bot conversations**: a mention of the app (and a bot's handle) starts the bot's chat on its host
  and binds the thread to it; replies come back on `/v1/connector/replies` and are posted as the
  GitHub App, or with a Linear organization's or Slack team's posting token. A Linear organization's
  token is the Linear app's own, installed as an app user (`actor=app`) from a one-click link the
  operator mints with `POST /admin/linear/app-install`; it is refreshed before it expires (BAD-1927).
- **Connect trips**: GitHub (the GitHub App's user authorization, and its install page for added
  access), Linear (OAuth with PKCE; the person's login is sealed to the desktop's key, so the cloud
  holds only ciphertext until the redeem) and Slack (Sign in with Slack), back to the desktop's
  loopback with a one-time result. Links, state and default bots come from what the trips recorded.
- **Shares**: a bot's `sharedWith` from its host's hello, the teammate's list, accept, decline and
  held messages, the host's sealed offer and a phone's share credential (by hash only). An invite
  sent to an email resolves when its person's connector token carries `email` with
  `email_verified: true`, which login mints from the email GitHub verified (BAD-1896). A share sent
  to a GitHub login (`{ shareId, githubLogin }` in `sharedWith`, kept in `share_logins`) resolves
  when its person's connector token carries that `github_login`, which login mints from the login
  GitHub gave at the account's last sign-in, beside `github_id`; with no verified email, its
  `share_resolved` names the account's GitHub no-reply address (BAD-1987).
- **The rest (BAD-1896)**: Request access (a Slack or Linear mention from someone a bot does not take
  is recorded for the bot's account, with a link only its owner's Orca opens), Linear and GitHub
  member lookups, turn state (each host's turn events kept per conversation; Slack threads get
  pickup and done reactions), the shared verbs on `actions` (post, read, react, edit, delete), a
  bot's own posts, item asks (a Slack question card per cycle, answered with its buttons through
  Slack interactivity at `/webhooks/slack/interactions`) and cloud-hosted webhooks
  (`https://connector.<domain>/hooks/<hookId>/<key>`). Not served: Discord and a bot's own Slack
  app.
- **The Slack app**: `cloud/apps/blackfish-connector/slack-manifest.yaml` (replace `<domain>`;
  the README's "Slack app" section has the steps after it is created).

Secrets: `ADMIN_TOKEN`, `TOKEN_KEY`, the GitHub App's `GITHUB_APP_ID`, `GITHUB_APP_SLUG`,
`GITHUB_APP_BOT_USER_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`
and `GITHUB_WEBHOOK_SECRET`, `LINEAR_CLIENT_ID` (and optionally `LINEAR_CLIENT_SECRET`), and the Slack app's `SLACK_CLIENT_ID`,
`SLACK_CLIENT_SECRET` and `SLACK_SIGNING_SECRET`. The deploy reads each from its stored name
(`BLACKFISH_GITHUB_WEBHOOK_SECRET`, `BLACKFISH_CONNECTOR_TOKEN_KEY` and so on; the table is in
`cloud/apps/blackfish-connector/README.md`). Live check: `curl https://connector.<domain>/health`
answers `{"ok":true,"service":"blackfish-connector"}`.

## push.\<domain\>: phone notifications (BAD-1891)

`cloud/apps/blackfish-push` (`blackfish-push`) serves `cloud/packages/push-contract`, the API the
desktop's `PushGatewayClient` already speaks, and sends through APNs. Android (FCM) is not wired yet:
an Android registration is kept, and each send to it reports `fcm_not_configured`.

- **Hosts, not accounts.** A desktop proves it holds its pairing key (an X25519 sealed challenge
  answered with an HMAC over a transcript that binds the gateway origin, `PUBLIC_URL`), and gets a
  session token. The host's id is its key fingerprint, the same as its relay host id. No sign-in is
  needed: a host reaches only the phones it registered itself.
- **Routes.** `POST /v1/host/challenge`, `POST /v1/host/session` (rate limited per address),
  `POST/GET /v1/devices`, `DELETE /v1/devices/:id`, `POST /v1/send` (Bearer session), `GET /health`.
- **State.** One Durable Object per host (`PushHost`): its challenges, session, phones (at most 64),
  send quota (300 per kind per 15 minutes) and delivery queue, worked by an alarm with backoff on
  429 and 5xx. A 410, or a 400 `BadDeviceToken`/`Unregistered`, retires the phone. One Durable Object
  per phone token (`PushPhone`) adds up every host's Needs-you count into one icon badge.
- **Badge.** Besides the contract's `alert` and `dismiss`, the desktop sends `kind: "badge"` with a
  count; the gateway accepts it and sends the phone the sum across hosts.
- **APNs.** Token auth (ES256 JWT from the `.p8` key, cached 50 minutes) over the Worker's `fetch`;
  the payload is upstream's `{aps, orca}`, read by the phone's `readOrcaPushPayload`. The topic is
  the iPhone app's bundle id, `APNS_TOPIC`.

Deploy: `BLACKFISH_CLOUD_DOMAIN=<domain> pnpm run deploy` in `cloud/apps/blackfish-push` (the
kit's deploy script, which adds the route `push.<domain>` and the vars `PUBLIC_URL`
(`https://push.<domain>`) and `APNS_TOPIC` (the domain reversed, then `.blackfish`)). Worker secrets
from stdin, from Infisical: `APNS_KEY` (the `.p8` file, from `BLACKFISH_APNS_KEY`), `APNS_KEY_ID`
(`BLACKFISH_APNS_KEY_ID`), `APNS_TEAM_ID` (`APPLE_TEAM_ID`). A push to a TestFlight or App Store
build goes to Apple's production APNs host, a development build's to the sandbox host; the desktop
says which per phone. Live check: `curl https://push.<domain>/health` answers `{"ok":true,...}`; with the
provider set to Blackfish, a finished agent task notifies a paired phone running the app.

## relay.\<domain\>: phone relay (BAD-1891)

`cloud/apps/blackfish-relay` (`blackfish-relay`) is upstream's Cloudflare relay
(`cloud/apps/relay-edge`), unchanged, on its object backend (each host's credentials in its own
Durable Object, no Postgres) with its edge director on. It serves `cloud/packages/relay-contract`
for a phone that pairs with no direct route to the desktop; pairing over the LAN, Tailscale or any
VPN does not use it and is unchanged.

- **Two hostnames.** `relay.<domain>` is the director the desktop dials (`/v1/assign`,
  `/v1/resolve`, `/v1/regions`, and the phone's invite move); it hands out `relay-cell.<domain>` as
  the cell, where hosts, phones and data splice. relay-edge needs the two to differ.
- **Tokens.** The desktop's relay token is login's (`aud` `orca-relay`, `purpose`
  `host-control`, `relayHostId`), checked against `https://login.<domain>/.well-known/jwks.json` with
  issuer `https://login.<domain>`. Login refuses a relay token for a host another account owns
  (`host_owned_elsewhere`); that matters here, because relay-edge lets a second account's token for a
  placed host take it over (a new assignment epoch that drops its paired phones).
- **Region probes.** relay-edge's catalog still lists region probe hosts that do not exist yet; a
  failed probe only leaves the desktop with no region preference.

Deploy: `BLACKFISH_CLOUD_DOMAIN=<domain> pnpm run deploy` in `cloud/apps/blackfish-relay` adds the
routes `relay.<domain>` and `relay-cell.<domain>` and the vars `DIRECTOR_HOSTNAME`,
`DIRECTOR_EDGE_URL`, `RELAY_AUTH_ISSUER`, `RELAY_JWKS_URL` and `ADMIN_ISSUER`. One Worker secret:
`ADMIN_SIGNING_KEY`, 32 or more random characters that nothing else holds (the object backend
requires it; no outside director calls the admin endpoints):
`openssl rand -base64 48 | pnpm exec wrangler secret put ADMIN_SIGNING_KEY --env production`. Live
check: `curl https://relay.<domain>/v1/regions` answers the region list; with the provider set to
Blackfish, a phone paired by QR away from the desktop's network connects.

### Tests

- `cloud/apps/blackfish-push/test/push-gateway.test.ts`: the Worker in local workerd and a stand-in
  APNs; the provider is Blackfish (`blackfish.example`, the push override pointed at the local
  Worker, upstream's switch off) and the app's `resolvePushGatewayOrigin` gives the address. The
  desktop's real `PushGatewayClient` registers and sends; the stand-in checks the topic, headers and
  provider token, and the phone's `readOrcaPushPayload` reads the body. Also the badge sum, host
  isolation, a 410 retiring the phone, forged proofs and the provider `none` sending nothing.
- `cloud/apps/blackfish-relay/test/relay-splice.test.ts`: the Worker over https (wrangler's local
  certificate) with a director and a cell host; the director is the one `getOrcaCloudAuthConfig`
  gives with the provider Blackfish. A real desktop RPC server is assigned, opens its control
  channel and data transport; the phone's own invite move and relay RPC client reach it end to end
  encrypted. Tokens for another host, or not signed by login, are refused.
- `test/wrangler-config.test.ts` in each: the conventions, and that the deploy script gives every
  route and var the Worker needs from the domain alone.

## The Blackfish iPhone app (BAD-1892)

The phone app (`mobile/`, Expo) built with the Blackfish provider is its own app, so it installs
beside upstream's Orca app and the push gateway can reach it.

- **Build settings.** `EXPO_PUBLIC_BLACKFISH_CLOUD_PROVIDER=blackfish` and
  `EXPO_PUBLIC_BLACKFISH_CLOUD_DOMAIN=<domain>` (from Infisical `BLACKFISH_CLOUD_DOMAIN`, never
  committed). With both, `mobile/plugins/fork/blackfish-ios-identity.js` names the app Blackfish and
  makes its bundle id the domain reversed, then `.blackfish`: the `APNS_TOPIC` push.\<domain\> is
  deployed with. `BLACKFISH_APPLE_TEAM_ID` is the signing team; `BLACKFISH_IOS_BUNDLE_ID` overrides
  the bundle id (then deploy push with the same topic). The feedback endpoint stays unset, so the
  phone posts no diagnostics (BAD-895). The app asks no App Store for updates; TestFlight brings them.
- **Pairing.** Unchanged: a QR from the desktop pairs over the LAN, Tailscale or any VPN directly;
  the relay at relay.\<domain\> is only for a phone with no direct route.
- **Push.** The phone gives its APNs token to the host it pairs with; the host registers it with
  push.\<domain\> (BAD-1891). A TestFlight build has `aps-environment` production, so the desktop
  marks the phone production and the gateway sends to Apple's production APNs host.
- **Shipping.** `mobile/scripts/fork/blackfish-ios-testflight.sh` on a Mac with Xcode 27.1 or later,
  run from a logged-in session (code signing needs the login keychain, which a plain ssh session
  cannot open; a launchd job in the `gui/<uid>` domain works). It reads `ASC_KEY_ID`, `ASC_ISSUER_ID`,
  `ASC_KEY_P8`, `APPLE_TEAM_ID` and `BLACKFISH_CLOUD_DOMAIN` with `secret get`, registers the app's
  and the widget extension's bundle ids through the App Store Connect API (`asc-app-record.mjs`) with
  Push and App Groups turned on, prebuilds, runs `pod install`, archives with automatic signing and
  uploads. `--no-upload` archives and exports only.
- **Two one-time steps for a person** (Apple's API and Xcode's API-key signing can do neither):
  the App Store Connect app record (New App, iOS, the bundle id, SKU = bundle id; the script stops
  with those values until it exists), and the App Group the agents widget shares with the app,
  `group.<bundle id>.blackfish` (developer portal, Identifiers, App Groups, then tick it on the
  app's App ID and on `<bundle id>.BlackfishWidgets`). Until the group exists, build with
  `BLACKFISH_IOS_WIDGETS=0`: the app without the widget and Live Activity; without it the archive
  fails with "Authentication failed" and a profile lacking the App Groups capability.
- **Foldables.** Built with the iOS 27.1 SDK or later, with the generated launch screen and no
  fixed-size window, the app fills a foldable iPhone's inner display instead of running letterboxed.
- **Tests.** `mobile/src/fork/ios-app/`: the real Expo config under the provider, its bundle id
  against blackfish-push's real deploy topic, the upstream build unchanged, and the App Store Connect
  calls against a stand-in API. The Mobile fork tests step runs them.
- **Live check.** Install the TestFlight build, pair it with a desktop over Tailscale, and with the
  desktop's provider set to Blackfish finish an agent task: the phone shows the notification sent
  through push.\<domain\>.

## Shared code: the worker kit (BAD-1887)

`cloud/packages/blackfish-worker-kit` (`@blackfish-cloud/worker-kit`) is shared by the Workers:

- `hosts.ts`: service names, and the hostnames, issuer and JWKS address for a domain.
- `auth.ts`: `verifyBearer` / `verifyToken`, the bearer check.
- `wrangler-conventions.ts`: the checked-in `wrangler.jsonc` names no host
  (`checkBlackfishWranglerConfig`): the top level is the local Worker (`blackfish-<service>-local`,
  `workers_dev: false`, no routes), `env.production` is `blackfish-<service>` with
  `workers_dev: false` and no routes, and no var is named like a secret.
  `checkBlackfishDeployConfig` checks a generated deploy config: custom domains only, the first on
  `<service>.<domain>`, further ones on another host of the same domain, no other zone and no
  workers.dev route.
- `deploy.ts` (Node only, `@blackfish-cloud/worker-kit/deploy`): from a Worker's folder,
  `BLACKFISH_CLOUD_DOMAIN=<domain> tsx ../../packages/blackfish-worker-kit/src/deploy.ts <service> [--extra-host <label>]... [--var NAME=VALUE]... [--dry-run]`
  writes the generated config beside `wrangler.jsonc` (git ignores it), checks it, runs
  `wrangler deploy --env production` and removes it. The relay passes `--extra-host relay-cell`.
  `--var` adds a production var, with `{domain}` (and `{domain-reversed}`) filled in, so a var that
  names a host needs no domain in the repository; a var named like a secret is refused (BAD-1891).
  The push and relay Workers keep their arguments in their `deploy` script.
- `testing/`: starts the real Worker in local workerd through wrangler from its own
  `wrangler.jsonc` (in memory; on a port picked first with `freePort` and over https with `secure`
  when the Worker's vars name its own origin), and signs test tokens with a key made for the run.

New Workers use the kit; the login, connector and share Workers landed first with their own deploy
scripts and may move onto it.

## Tests and the release run

- Each package's `test/**/*.test.ts` runs with vitest; Worker tests start the real Worker in local
  workerd. Each service also has a test through the real app wiring with the provider set to
  `blackfish`. Each must fail with its part undone.
- fork-sync installs the `cloud/` workspace before Fork tests (the desktop's wiring tests start
  Workers too), and its "Blackfish Cloud tests" step runs the `test` script of every
  `@blackfish-cloud/*` package. Every `cloud/apps/blackfish-*` and `cloud/packages/blackfish-*` is
  named `@blackfish-cloud/<name>`; `fork-tests.mjs check` fails on one named otherwise, or with no
  test script or no test file.

## Deploy, in general

- The domain is a Cloudflare zone. Secrets are never in the repository or in vars; they are read
  from the deployer's secret store and set with `wrangler secret put NAME` from stdin.
- Names every deploy uses: `CLOUDFLARE_API_TOKEN` (Workers scripts and routes, Durable Objects, D1,
  R2, Queues on the account; DNS edit on the zone), `CLOUDFLARE_ACCOUNT_ID`,
  `BLACKFISH_CLOUD_DOMAIN`. Each service section names its own.
- Proof of a deploy is a real request from outside to `https://<service>.<domain>`.

## Status

| Card     | What                                                    | State  |
| -------- | ------------------------------------------------------- | ------ |
| BAD-1887 | Provider switch, resolver, this doc's frame, worker kit | landed |
| BAD-1888 | Login Worker                                            | landed |
| BAD-1889 | Connector Worker                                        | landed |
| BAD-1890 | Share links and feeds Workers                           | landed |
| BAD-1895 | Phone server sign-in, share links, login rate limits    | landed |
| BAD-1891 | Push and relay Workers                                  | landed |
| BAD-1892 | Blackfish iPhone app, TestFlight                        | landed |
| BAD-1957 | Sign-in by invite, bot sharing invites, teamSharing     | landed |

Each service card updates its row, its section and the secret names it needs.
