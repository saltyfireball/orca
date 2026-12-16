# Blackfish connector

The Blackfish Cloud connector: a Cloudflare Worker that serves Orca's connector contract
(`cloud/packages/connector-contract`) at `https://connector.<domain>`, so a desktop or orcad host
with the cloud provider set to Blackfish gets its GitHub, Linear and Slack events from here instead
of upstream's hosted connector. FORK.md "Blackfish Cloud connector (BAD-1889)" describes how the app
chooses it.

The repository never names the real domain: `wrangler.jsonc` is for local runs only (no routes), and
`scripts/deploy.mjs` writes the production config from `BLACKFISH_CLOUD_DOMAIN`.

## What it does

- `/v1/connector/hello`, `poll`, `acks`, `events`: a host says hello with its bots' event rules,
  holds a poll, and gets trigger deliveries for events that match them. Deliveries live in one
  Durable Object per host until the host acks them done (redelivered after a lease or a new hello
  until received; listed as unsettled after a new hello until done).
- `/v1/connector/replies` (BAD-1893): a bot's answer, posted where its conversation is, once per
  reply id, only by the host the thread is bound to.
- `/v1/connector/{github,linear,slack}/connect` and `.../connect/redeem`, with the browser's side at
  `/connect/<source>/callback` and `/connect/github/setup`: connect trips (see Connect below).
- `/v1/connector/links`, `github/state`, `github/link`, `github/default-bot`, `linear/state`,
  `linear/workspaces/<id>` and `.../default-bot`: what the account linked, and its default bots.
- `/v1/shares/*` and `/v1/connector/bots/<id>/shares/<share>/{offer,devices/<id>}`: bot shares.
- `/webhooks/github`, `/webhooks/linear`, `/webhooks/slack`: signed ingress. Each delivery id is
  routed once, to the hosts of every account that may hear that workspace (its owner, and accounts
  whose person proved on a connect trip that they belong there). A message that mentions the app
  starts a bot conversation (below).
- `/admin/*` (Bearer `ADMIN_TOKEN`): accounts, host keys, installation links, posting tokens.
- `/health`.

Not served yet: access requests (answered empty), cloud-hosted webhooks, `actions`, item asks, a
bot's own Slack app and Slack grants, bot posts outside a conversation, member lookups and Discord.
Those routes answer 404.

## Bot conversations

`@<app> [handle] words` in a GitHub issue or pull request (the app's slug), a Linear issue or comment
(the organization's mention names) or Slack (`<@app user>`) starts the bot's chat on its host: the
bot named by the handle, else the asker's default bot, else the only bot the asker may ask there.
The asker must be the account's own person in that workspace or on the bot's Who can ask for it.
The thread is then the bot's: later messages there from people who may ask continue it. Replies are
posted as the GitHub App (needs `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY`, and the app's Issues
and Pull requests write permission), and on Linear and Slack with the workspace's posting token:

```sh
curl -X PUT -H "authorization: Bearer $ADMIN_TOKEN" \
  -d '{"source":"slack","workspaceId":"<team id>","token":"<bot token>"}' https://connector.<domain>/admin/post-tokens
```

## Connect

The desktop's Connect buttons (Settings, and the card `orca bot connectors --offer` shows) run one
browser trip per source; each needs `TOKEN_KEY` (32 random bytes, base64url) and the source's app:

- **GitHub**: the GitHub App's client id and secret (`GITHUB_APP_CLIENT_ID`,
  `GITHUB_APP_CLIENT_SECRET`), its callback URL `https://connector.<domain>/connect/github/callback`,
  and its Setup URL `https://connector.<domain>/connect/github/setup` (redirect on update on).
- **Linear**: an OAuth app with the redirect URI `https://connector.<domain>/connect/linear/callback`;
  its client id is `LINEAR_CLIENT_ID` (PKCE, no secret: the desktop refreshes the login it keeps with
  the client id alone).
- **Slack**: Sign in with Slack on the Slack app (`SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`), with the
  redirect URL `https://connector.<domain>/connect/slack/callback`.

A source without its app configured answers 404, which the desktop shows as that source being off.

## Accounts and hosts

An account is one person; it may have many hosts. A host authenticates with either:

- a connector token from the Blackfish login service (ES256 JWT, issuer `https://login.<domain>`,
  audience `orca-connector`, purpose `connector`, claims `sub` (the account), `mid` (the install)
  and `github_id`); the account and host are recorded the first time they are seen, or
- a host key (`bfk_...`) the operator issues, until the host signs in to the login service.

A GitHub installation is recorded when the app is installed and belongs to the account whose
`github_id` is the installer's. A Linear organization or a Slack team is linked to an account by
the operator.

## Local

```sh
cd cloud
pnpm install
pnpm --filter @blackfish-cloud/connector test     # Worker tests in workerd, with a local stand-in
                                                  # for GitHub, Linear and Slack (test/fake-sources.ts)
pnpm --filter @blackfish-cloud/connector dev      # http://127.0.0.1:8791
```

## Deploy

Needs a Cloudflare token that can edit Workers, D1 and DNS on the zone, and the domain:

```sh
cd cloud/apps/blackfish-connector
BLACKFISH_CLOUD_DOMAIN=<domain> CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... \
  BLACKFISH_CONNECTOR_ADMIN_TOKEN=... BLACKFISH_CONNECTOR_TOKEN_KEY=... ... node scripts/deploy.mjs
```

It finds or creates the D1 database `blackfish-connector`, writes and checks
`.wrangler/deploy/wrangler.production.json` (route `connector.<domain>` as a custom domain, the
login service's issuer and keys on the same domain, workers.dev off), deploys, and sets whichever of
the Worker's secrets are present in the environment. Each is read under its stored name first, then
the Worker's own name (`SECRETS` in `scripts/deploy-config.mjs`):

| Worker secret | Stored as |
| --- | --- |
| `ADMIN_TOKEN` | `BLACKFISH_CONNECTOR_ADMIN_TOKEN` |
| `TOKEN_KEY` (32 random bytes, base64url) | `BLACKFISH_CONNECTOR_TOKEN_KEY` |
| `GITHUB_WEBHOOK_SECRET` | `BLACKFISH_GITHUB_WEBHOOK_SECRET` |
| `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_BOT_USER_ID` | `BLACKFISH_GITHUB_APP_ID`, `BLACKFISH_GITHUB_APP_SLUG`, `BLACKFISH_GITHUB_APP_BOT_USER_ID` |
| `GITHUB_APP_PRIVATE_KEY` (PEM), `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` | `BLACKFISH_GITHUB_APP_PRIVATE_KEY`, `BLACKFISH_GITHUB_APP_CLIENT_ID`, `BLACKFISH_GITHUB_APP_CLIENT_SECRET` |
| `LINEAR_CLIENT_ID` | `BLACKFISH_LINEAR_CLIENT_ID` |
| `LINEAR_WEBHOOK_SECRET` | `BLACKFISH_CONNECTOR_LINEAR_WEBHOOK_SECRET` |
| `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` | `BLACKFISH_SLACK_CLIENT_ID`, `BLACKFISH_SLACK_CLIENT_SECRET` |
| `SLACK_SIGNING_SECRET` | `BLACKFISH_CONNECTOR_SLACK_SIGNING_SECRET` |

`--dry-run` stops after the config.

## Sources

- **GitHub**: a GitHub App with the webhook URL `https://connector.<domain>/webhooks/github`, its
  webhook secret as `BLACKFISH_GITHUB_WEBHOOK_SECRET`, and events Issues, Issue comment, Pull request, Pull
  request review, Pull request review comment and Workflow run. `@<app slug>` in an issue, PR or
  comment is a `mentioned` event.
- **Linear**: a webhook to `https://connector.<domain>/webhooks/linear` for Issues and Comments;
  link the organization with its signing secret:
  `POST /admin/installations {"source":"linear","workspaceId":"<org id>","accountId":"<account>","webhookSecret":"<secret>","mentionNames":["<name>"]}`.
- **Slack**: Event Subscriptions to `https://connector.<domain>/webhooks/slack` (app_mention,
  message.channels, reaction_added), the signing secret as `SLACK_SIGNING_SECRET`, and the team
  linked with `POST /admin/installations {"source":"slack","workspaceId":"<team id>","accountId":"<account>"}`.

## Admin

```sh
curl -H "authorization: Bearer $ADMIN_TOKEN" -d '{"id":"<account>","githubUserId":"<id>"}' https://connector.<domain>/admin/accounts
curl -H "authorization: Bearer $ADMIN_TOKEN" -d '{"accountId":"<account>","name":"laptop"}' https://connector.<domain>/admin/hosts
# -> {"hostId":"key:...","key":"bfk_..."}: put the key in the host's Blackfish connector key setting.
curl -H "authorization: Bearer $ADMIN_TOKEN" https://connector.<domain>/admin/hosts/<host id>/queue
```
