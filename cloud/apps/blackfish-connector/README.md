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
- `/v1/connector/github/state`, `linear/state`, `links`, `access-requests`: what this cloud knows
  about the account (its installations and linked workspaces).
- `/webhooks/github`, `/webhooks/linear`, `/webhooks/slack`: signed ingress. Each delivery id is
  routed once, only to the hosts of the account that owns the installation.
- `/admin/*` (Bearer `ADMIN_TOKEN`): accounts, host keys, installation links.
- `/health`.

Not served yet: bot conversations started by a person (start and send deliveries, replies posted
back to the source), the connect flows, shares and cloud-hosted webhooks. Those routes answer 404.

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
pnpm --filter @blackfish-cloud/connector test     # Worker tests in workerd
pnpm --filter @blackfish-cloud/connector dev      # http://127.0.0.1:8791
```

## Deploy

Needs a Cloudflare token that can edit Workers, D1 and DNS on the zone, and the domain:

```sh
cd cloud/apps/blackfish-connector
BLACKFISH_CLOUD_DOMAIN=<domain> CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... \
  ADMIN_TOKEN=... GITHUB_WEBHOOK_SECRET=... GITHUB_APP_SLUG=... GITHUB_APP_BOT_USER_ID=... \
  node scripts/deploy.mjs
```

It finds or creates the D1 database `blackfish-connector`, writes and checks
`.wrangler/deploy/wrangler.production.json` (route `connector.<domain>` as a custom domain, the
login service's issuer and keys on the same domain, workers.dev off), deploys, and sets whichever of
the Worker's secrets are present in the environment (`ADMIN_TOKEN`, `GITHUB_WEBHOOK_SECRET`,
`GITHUB_APP_SLUG`, `GITHUB_APP_BOT_USER_ID`, `LINEAR_WEBHOOK_SECRET`, `SLACK_SIGNING_SECRET`).
`--dry-run` stops after the config.

## Sources

- **GitHub**: a GitHub App with the webhook URL `https://connector.<domain>/webhooks/github`, its
  webhook secret as `GITHUB_WEBHOOK_SECRET`, and events Issues, Issue comment, Pull request, Pull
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
