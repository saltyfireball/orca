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
  holds a poll, and gets trigger deliveries for events that match them. A poll under a hello answered with
  another feature list than the Worker has now answers `hello_required` (BAD-1929), so after a deploy
  that changes the features every host says hello again and learns them. Deliveries live in one
  Durable Object per host until the host acks them done (redelivered after a lease or a new hello
  until received; listed as unsettled after a new hello until done).
- `/v1/connector/replies` (BAD-1893): a post a host makes where its conversation is, once per
  reply id, only by the host the thread is bound to. A delivery's answer itself comes on the turn
  end (below).
- `/v1/connector/{github,linear,slack}/connect` and `.../connect/redeem`, with the browser's side at
  `/connect/<source>/callback` and `/connect/github/setup`: connect trips (see Connect below).
- `/v1/connector/links`, `github/state`, `github/link`, `github/default-bot`, `linear/state`,
  `linear/workspaces/<id>` and `.../default-bot`: what the account linked, and its default bots.
- `/v1/shares/*` and `/v1/connector/bots/<id>/shares/<share>/{offer,devices/<id>}`: bot shares.
- `/webhooks/github`, `/webhooks/linear`, `/webhooks/slack`: signed ingress. Each delivery id is
  routed once, to the hosts of every account that may hear that workspace (its owner, and accounts
  whose person proved on a connect trip that they belong there). An account that does not own the
  installation hears only what its person sees (BAD-1917): a public repository or channel, a GitHub
  repository or Linear team its latest connect trip listed, and a private Slack channel or direct
  message its person is in (`conversations.members` with the team's posting token, kept 5 minutes).
  A message that mentions the app starts a bot conversation (below).
  A delivery no account hears yet is answered but not remembered, so a redelivery (GitHub keeps the
  id) is routed once the installer signs in or the organization is linked (BAD-1926). The answer is
  `{"ok":true,"queued":<deliveries>,"hosts":<hosts reached>}`, or `{"ok":true,"duplicate":true}`.
- BAD-1896: `/v1/connector/access-requests` (list, `redeem`, `<id>/decision`), `actions`,
  `item-asks`, `webhooks` and `webhook-calls`, `bots/<id>/posts` and `bots/<id>/linear/comments`,
  `linear/workspaces/<id>/members` and `github/users`, and turn state on `events` (see below).
- `/webhooks/slack/interactions`: Slack interactivity (an item ask's buttons).
- `/hooks/<hookId>[/<key>]`: a cloud-hosted webhook's calls.
- `/admin/*` (Bearer `ADMIN_TOKEN`): accounts, host keys, installation links, posting tokens, a
  Linear app-user install link and who a Linear posting token is (BAD-1927), a host's queue and turn
  state.
- `/health`.

Not served: a bot's own Slack app and Slack grants (`bots/<id>/slack/*`, `slack/grants`, a bot's
avatar) and Discord. Those routes answer 404, which the desktop reads as that feature being off.

## The rest of the contract (BAD-1896)

- **Request access.** A mention in Slack or Linear of a bot (by its handle, or the only bot turned on
  there) from someone it does not take records one request for the bot's account while it waits
  (7 days), names them as the source verified them (Slack: username, real name and picture through
  `users.info`; Linear: the email in the webhook's actor), and says in the thread that the owner was
  asked, with the owner's link `orca://bot/access-request?t=<token>`. Only the owner's account opens
  the link (`not_owner` otherwise), once, and only on a machine that has the bot (`not_here` leaves
  it unspent). The owner's Orca grants or declines it once; a grant is listed under `granted` until
  the bot's next hello lists the person.
- **Member lookups.** `linear/workspaces/<id>/members?q=` reads the organization's active members
  (no guests or apps) with its posting token; `github/users?q=` finds one GitHub user by exact login.
  Only a workspace the account reaches is read.
- **Turn state.** `events` batches are applied once per (hello, seq) in the host's Durable Object:
  each linked conversation's turn, prompt, acts-for and workers. A Slack thread's asking message
  gets `:eyes:` when a turn starts and `:white_check_mark:` (`:x:` for a failed turn) when it ends;
  an `unlinked` chat frees its thread. `GET /admin/hosts/<id>/turns` shows the state.
- **Turn answers (BAD-1934).** The hello answer does not list `replies.outbox`, so a host sends a
  delivery's answer as the `turn-ended` event's `lastAssistantMessage`. It is posted in the bound
  thread once per conversation and turn, before the done reaction; a `stateOnly` end and a turn
  typed in Orca (`origin: local`) post nothing. A post the source refuses still takes the events,
  and the Worker log says why, with Slack's own error code (`[blackfish-connector] turn answer not
  posted slack chat.postMessage answered not_in_channel`).
- **Actions** (`actions` is listed in the hello answer): `capabilities`, `places`, `post`, `read`,
  `react`, `edit` and `delete` by ref, as the GitHub App or with the workspace's posting token, in a
  workspace the account reaches, for a bot the calling host lists. A post is made once per `postId`.
  `edit` and `delete` take only the bot's own comment: a GitHub one is read first and must be the
  app's (`performed_via_github_app` is `GITHUB_APP_ID`, or its bot user), a Linear one must be the
  posting token's own user, each on the issue the ref names; anything else answers `not_own` (BAD-1916).
  Slack refuses another user's message itself.
  `find` (BAD-1938) names GitHub repositories only: `owner/name`, a repository link or any link
  inside one (a run's), or a `github:<installation>:<repo id>` ref, looked up as the app in each
  GitHub installation the account owns; each that reaches it is an exact match (label and key the
  repository's full name), none is an empty list. A subject, a project or a Slack or Linear name
  answers `unsupported` with `Blackfish Cloud finds only GitHub repositories so far ...`.
  A ref under an installation the account does not own (another provider's app) is looked up by its
  repository id in the account's own installations (BAD-1941).
  Other verbs answer `unsupported`. Refs: `github:<installation>:<repo id>[:<number>[:<comment id>]]`,
  `linear:<org>:<issue id>[::<comment id>]`, `slack:<team>:<channel>[:<thread ts>][:<message ts>]`.
- **A bot's own posts.** `bots/<id>/posts` posts in a Slack channel (the request's `teamId`, else
  the bot's first Slack workspace) and `bots/<id>/linear/comments` comments on a Linear issue by key,
  once per `postId`, with the workspace's posting token.
- **Item asks** (`item.ask.card`): the host bound to a Slack thread syncs one card per item cycle;
  a newer revision edits it, an older one is `stale`, another cycle waits (`active_cycle_conflict`)
  until the open one is retired. A one-question, single-choice card has a button per option; a press
  by the owner's person or someone on Who can ask is an `item_answer` delivery, once per card.
- **Cloud-hosted webhooks** (`webhooks`, listed while `TOKEN_KEY` is set): mint, list, read, pause,
  reveal, rotate (the old key works 24 hours, or stops now and cancels waiting calls), a sender's
  signing secret (`standard`, `github`, `linear`, `sentry`, `stripe`, `pagerduty`; generated or
  pasted), sample calls, call history, a call's scrubbed envelope and its one start grant under the
  run caps (200 per hook and 300 per account an hour). A caller POSTs to
  `https://connector.<domain>/hooks/<hookId>/<key>` (or with `Authorization: Bearer <key>`); the
  call is queued for the hook's rule when the host's hello lists it and its filters match, and the
  key never reaches the stored call. Keys are kept as hashes and sealed with `TOKEN_KEY`. A call
  reads `delivered` once its host takes the delivery (`refused` if the host refuses it), then
  `started` with its run; deleting a hook deletes its calls.

## Slack app

`slack-manifest.yaml` is the whole Slack app: replace `<domain>` and paste it at
https://api.slack.com/apps > Create New App > From a manifest. It holds only what the code uses: the
user scopes `openid profile email` (Sign in with Slack), the bot scopes `app_mentions:read`,
`channels:history`, `groups:history`, `reactions:read`, `chat:write`, `reactions:write` and
`users:read`, the events `app_mention`, `message.channels`, `message.groups` and `reaction_added` to
`/webhooks/slack`, Interactivity to `/webhooks/slack/interactions`, the redirect URL
`/connect/slack/callback`, and a bot user. Token rotation is off, since the bot token is stored once.

Then:

1. Store the app's credentials. Basic Information > App Credentials shows the Client ID
   (`BLACKFISH_SLACK_CLIENT_ID`), the Client Secret (`BLACKFISH_SLACK_CLIENT_SECRET`) and the
   Signing Secret (`BLACKFISH_CONNECTOR_SLACK_SIGNING_SECRET`).
2. Deploy (below), so the Worker has them; Slack checks the Event Subscriptions URL against the live
   Worker (Event Subscriptions > Retry if it was created first).
3. Install the app to the workspace (OAuth & Permissions > Install to Workspace). Desktop Connect
   buttons only sign a person in with Slack; they do not install the bot.
4. Link the team to its owner's account and store its Bot User OAuth Token (`xoxb-`, on OAuth &
   Permissions) with `POST /admin/installations` and `PUT /admin/post-tokens` (Sources and Bot
   conversations below). The bot token lives in D1, sealed with `TOKEN_KEY`, not in the deploy.
5. Turn a bot on in the team on its machine (the bot's Slack link to that team): the hello then
   lists the team for that bot (`slack.teams`, BAD-1929), and only such a bot takes a mention there.
6. Invite the bot to each channel it should hear (`/invite @Blackfish`). Teammates then use the
   desktop's Settings > Connect Slack, which proves who they are in that team.

A second workspace is a second install of the same app (Manage Distribution turns on installs
outside the app's own workspace) with its own link and posting token.

## Bot conversations

`@<app> [handle] words` in a GitHub issue or pull request (the app's slug), a Linear issue or comment
(the organization's mention names) or Slack (`<@app user>`) starts the bot's chat on its host: the
bot named by the handle, else the asker's default bot, else the router bot `dispatcher`, else the bot
named like the app, else the only bot the asker may ask there (BAD-1927).
The asker must be the account's own person in that workspace or on the bot's Who can ask for it.
The thread is then the bot's: later messages there from people who may ask continue it. Replies are
posted as the GitHub App (needs `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY`, and the app's Issues
and Pull requests write permission), and on Linear and Slack with the workspace's posting token:

```sh
curl -X PUT -H "authorization: Bearer $ADMIN_TOKEN" \
  -d '{"source":"slack","workspaceId":"<team id>","token":"<bot token>"}' https://connector.<domain>/admin/post-tokens
```

### Linear: install the app as an app user (BAD-1927)

A Linear organization's posting token is best the OAuth app's own token, installed with
`actor=app`, so replies post as the app (its app user) rather than as a person. Link the organization
first (`POST /admin/installations`, Sources below), then mint a one-click install link for it:

```sh
curl -H "authorization: Bearer $ADMIN_TOKEN" -d '{"workspaceId":"<org id>"}' https://connector.<domain>/admin/linear/app-install
# -> {"authorizeUrl":"https://linear.app/oauth/authorize?...&actor=app&...","expiresAt":"..."}
```

A workspace admin opens `authorizeUrl` (good for 7 days, once), picks the organization on Linear's
consent page and approves the scopes `read,write,app:mentionable`. Without `app:mentionable` Linear
refuses any comment that mentions the app user ("App user not valid") and its editor does not offer
it, so an install made before it was asked for needs a new link. Linear sends the browser back to the same
redirect URI the connect trips use, `https://connector.<domain>/connect/linear/callback`, which tells
the install by its state, spends the code (PKCE, plus `LINEAR_CLIENT_SECRET` when it is set), checks
the token is for the organization the link was made for (another one keeps nothing and says so) and
stores the token with its refresh token as that organization's posting token. Every use refreshes it
when it is within 5 minutes of expiring. The page says "Installed in <organization>".

When Linear refuses the exchange, the page and the Worker log name its OAuth error code (for
example `invalid_client`) and say when `LINEAR_CLIENT_SECRET` is not set. Worker logs are kept
(`observability` in `wrangler.jsonc`), so the dashboard's Logs tab shows a failure after the fact.
An app-user install wants the client secret: deploy with `BLACKFISH_LINEAR_CLIENT_SECRET` stored.

Who the stored token posts as, read with it the way a post reads it (the token is not shown):

```sh
curl -H "authorization: Bearer $ADMIN_TOKEN" https://connector.<domain>/admin/linear/workspaces/<org id>/viewer
# -> {"id":"...","name":"<app name>","displayName":"<handle>","app":true,"organization":{"id":"...","name":"..."}}
```

### Linear: agent sessions (BAD-1927)

With `app:mentionable`, a mention of the app user opens a Linear agent session, and Linear marks the
agent unresponsive unless it sends an activity within about 10 seconds. Turn on the OAuth app's own
webhook: Linear > Settings > API > OAuth applications > the app > Webhooks on, URL
`https://connector.<domain>/webhooks/linear`, and only "Agent session events" ticked (the
organization's webhook already sends Issues and Comments). Store the signing secret shown there as
`BLACKFISH_LINEAR_APP_WEBHOOK_SECRET` and deploy.

Then a session's `created` event gets a `thought` ("On it.") at once, with the posting token; its
comment is routed like a comment mention (only once, whichever of the two webhooks comes first), and
the bot's next reply on that issue is posted as the session's `response` activity, which Linear
shows as the app's reply in that thread. A follow-up in the session (`prompted`) continues the
conversation the same way. A session no bot takes gets a short response saying so.

To ask a bot in Linear, type `@` and pick the app in the editor, then the words.

Which bot a mention asks, everywhere: the bot whose handle follows the mention; else the asker's
default bot; else the router bot (handle `dispatcher`, the quick-task router's default name); else
the bot whose handle is the app's own mention name; else the only bot the asker may ask. A mention
no bot is picked for gets an answer in its thread: the handles to use when the asker may ask
several, and on Slack and Linear a Request access ask, "No bot here takes requests from you yet." or
"No bot is turned on here yet." A comment written by an app (an app user, whose email ends
`@oauthapp.linear.app`, or one Linear marks `botActor`) is never read as a message. Linear stores the
picked mention as a profile link (`[@Name](<https://linear.app/<org>/profiles/<handle>>)`), which the
ingress reads as `@<handle>`, so an organization's `mentionNames` holds the app user's handle.

## Connect

The desktop's Connect buttons (Settings, and the card `orca bot connectors --offer` shows) run one
browser trip per source; each needs `TOKEN_KEY` (32 random bytes, base64url) and the source's app:

- **GitHub**: the GitHub App's client id and secret (`GITHUB_APP_CLIENT_ID`,
  `GITHUB_APP_CLIENT_SECRET`), its callback URL `https://connector.<domain>/connect/github/callback`,
  and its Setup URL `https://connector.<domain>/connect/github/setup` (redirect on update on).
  An install made on GitHub's own pages comes back there with no `state` and gets a page saying
  to return to Orca; the installation itself is recorded from the app's `installation` webhook.
- **Linear**: an OAuth app with the redirect URI `https://connector.<domain>/connect/linear/callback`;
  its client id is `LINEAR_CLIENT_ID` (PKCE, no secret: the desktop refreshes the login it keeps with
  the client id alone). The same app installs as an app user from an admin link (BAD-1927, above);
  its client secret `LINEAR_CLIENT_SECRET` is optional and sent along when set.
- **Slack**: Sign in with Slack on the Slack app (`SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`), with the
  redirect URL `https://connector.<domain>/connect/slack/callback`.

The sign-in alone gives nothing (BAD-2304): what it proved stays sealed in the trip, and the link,
the workspaces and their repositories or teams are recorded when the account that started the trip
redeems its result. The page after the sign-in names that account and goes on to its computer after
3 seconds. GitHub's install page carries a code only the signed-in browser has, beside the state.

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

## Limits (BAD-1918)

- **Rate limits.** Cloudflare rate-limit bindings, counted per location over 60 seconds, on every
  route but `/health`; the list is `scripts/rate-limits.mjs`, which `wrangler.jsonc` and so the
  deployed config carry (`test/deploy-config.test.ts` and `test/limits.test.ts` check):

  | Binding            | Key                                | Limit | Where                                                                   |
  | ------------------ | ---------------------------------- | ----- | ----------------------------------------------------------------------- |
  | `IP_LIMIT`         | `CF-Connecting-IP` and route group | 1200  | `/v1/*`, `/webhooks/*`, `/hooks/*`, `/admin/*`, before anything is read |
  | `CONNECT_IP_LIMIT` | `CF-Connecting-IP`                 | 120   | `/connect/*` (the browser's pages)                                      |
  | `HOST_LIMIT`       | the host                           | 600   | `/v1/*` once the host's credential checks                               |
  | `HOOK_LIMIT`       | the hook                           | 120   | `/hooks/<id>` once its key checks; counted `over_budget` in its history |

  Past a limit: `429 {"error":"rate_limited"}` with `Retry-After: 60`.

- **Tokens.** A login token is checked by the worker kit's `verifyToken` (signature, issuer,
  audience, `exp` and `sub` required, purpose `connector`), so one with no expiry is refused, and a
  checked one is reused for at most a minute and never past its `exp`. A host key is looked up on
  every request, so a removed key stops at once.
- **Bodies.** Webhook ingress refuses a missing or malformed signature header (and a stale Slack
  timestamp) before reading the body, and reads a body only up to its cap: 1 MB for Linear and Slack,
  25 MB for GitHub (GitHub's own cap), 1 MB for a cloud-hosted webhook's call; a body with no length
  is cut off there, not read to its end.
- **Stored calls.** A cloud-hosted webhook's calls and its refusal counts are kept 7 days (as long
  as a host keeps an unreceived delivery), and at most 100 settled calls per hook; each call prunes
  its own hook, and the hourly cron (`17 * * * *`) sweeps every hook.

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

| Worker secret                                                                      | Stored as                                                                                                  |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `ADMIN_TOKEN`                                                                      | `BLACKFISH_CONNECTOR_ADMIN_TOKEN`                                                                          |
| `TOKEN_KEY` (32 random bytes, base64url)                                           | `BLACKFISH_CONNECTOR_TOKEN_KEY`                                                                            |
| `GITHUB_WEBHOOK_SECRET`                                                            | `BLACKFISH_GITHUB_WEBHOOK_SECRET`                                                                          |
| `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_BOT_USER_ID`                       | `BLACKFISH_GITHUB_APP_ID`, `BLACKFISH_GITHUB_APP_SLUG`, `BLACKFISH_GITHUB_APP_BOT_USER_ID`                 |
| `GITHUB_APP_PRIVATE_KEY` (PEM), `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` | `BLACKFISH_GITHUB_APP_PRIVATE_KEY`, `BLACKFISH_GITHUB_APP_CLIENT_ID`, `BLACKFISH_GITHUB_APP_CLIENT_SECRET` |
| `LINEAR_CLIENT_ID`, `LINEAR_CLIENT_SECRET` (optional)                              | `BLACKFISH_LINEAR_CLIENT_ID`, `BLACKFISH_LINEAR_CLIENT_SECRET`                                             |
| `LINEAR_WEBHOOK_SECRET`                                                            | `BLACKFISH_CONNECTOR_LINEAR_WEBHOOK_SECRET`                                                                |
| `LINEAR_APP_WEBHOOK_SECRET` (optional: the OAuth app's webhook, agent sessions)    | `BLACKFISH_LINEAR_APP_WEBHOOK_SECRET`                                                                      |
| `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`                                           | `BLACKFISH_SLACK_CLIENT_ID`, `BLACKFISH_SLACK_CLIENT_SECRET`                                               |
| `SLACK_SIGNING_SECRET`                                                             | `BLACKFISH_CONNECTOR_SLACK_SIGNING_SECRET`                                                                 |

`--dry-run` stops after the config.

## Sources

- **GitHub**: a GitHub App with the webhook URL `https://connector.<domain>/webhooks/github`, its
  webhook secret as `BLACKFISH_GITHUB_WEBHOOK_SECRET`, and events Issues, Issue comment, Pull request, Pull
  request review, Pull request review comment and Workflow run. `@<app slug>` in an issue, PR or
  comment is a `mentioned` event. A completed workflow run that ended `failure` or `timed_out` is a
  `ci_failed` on the repository and on each pull request it ran for, with the text
  `<run name>: <conclusion>`, once per commit (BAD-1941), except that each scheduled or dispatched
  run (`schedule`, `workflow_dispatch`, `repository_dispatch`) fires once on its own, so a new one
  failing on a commit that already failed fires again (BAD-2024). Cancelled, `action_required` and other
  results are not, and neither is a run whose head is in another repository (an outside
  contributor's fork); the desktop also starts the rule only for a run its owner, someone on the
  bot's GitHub Who can ask, or the rule's `from=` started (BAD-1960). A rule's repository ref
  matches by the repository id, so one saved under another provider's app installation still matches.
  A `pr_conflicted` rule's pull request is read as the app (Pull requests permission) after it is
  opened or pushed, after a merge, and after a push's Workflow run on a branch with no pull request,
  and each rule hears of a conflict once (BAD-2300). `deploy_finished` and `security_alert` are not
  sent, and the hello answer does not list them, so the app refuses a new rule on one. They would need
  Deployments (read) with the Deployment status event, and Dependabot alerts, Code scanning alerts and
  Secret scanning alerts (read) with their three alert events.
- **Linear**: a webhook to `https://connector.<domain>/webhooks/linear` for Issues and Comments;
  link the organization with its signing secret:
  `POST /admin/installations {"source":"linear","workspaceId":"<org id>","accountId":"<account>","webhookSecret":"<secret>","mentionNames":["<name>"]}`.
- **Slack**: Event Subscriptions to `https://connector.<domain>/webhooks/slack` (app_mention,
  message.channels, message.groups, reaction_added; `slack-manifest.yaml` sets them), the signing secret as `SLACK_SIGNING_SECRET`, and the team
  linked with `POST /admin/installations {"source":"slack","workspaceId":"<team id>","accountId":"<account>"}`.

## Admin

```sh
curl -H "authorization: Bearer $ADMIN_TOKEN" -d '{"id":"<account>","githubUserId":"<id>"}' https://connector.<domain>/admin/accounts
curl -H "authorization: Bearer $ADMIN_TOKEN" -d '{"accountId":"<account>","name":"laptop"}' https://connector.<domain>/admin/hosts
# -> {"hostId":"key:...","key":"bfk_..."}: put the key in the host's Blackfish connector key setting.
curl -H "authorization: Bearer $ADMIN_TOKEN" https://connector.<domain>/admin/hosts/<host id>/queue
```
