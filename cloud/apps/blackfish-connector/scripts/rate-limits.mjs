// The connector Worker's rate limits (BAD-1918, docs/blackfish-cloud.md): Cloudflare rate-limit
// bindings, counted per location over a 60 s window. The one list: wrangler.jsonc (checked by
// test/deploy-config.test.ts), the production config (which keeps wrangler.jsonc's) and the test
// harness read it. A namespace id is account-wide, so these stay clear of the other Workers' (1000,
// 1001, 18911, 18912, 18951-18953).
//
// IP_LIMIT: every route but /health, per IP and route group (the contract, webhook ingress,
//   cloud-hosted webhook calls, the operator's API). Many hosts can share one address, and GitHub,
//   Linear and Slack send from a few.
// CONNECT_IP_LIMIT: the browser's connect pages per IP. A person connects a few times a minute at most.
// HOST_LIMIT: per host on the contract, once its credential checks (a held poll, events, acks).
// HOOK_LIMIT: per cloud-hosted webhook, once its key checks; past it a call is answered 429 and counted.
export const RATE_LIMITS = [
  { name: 'IP_LIMIT', namespace_id: '18961', simple: { limit: 1200, period: 60 } },
  { name: 'CONNECT_IP_LIMIT', namespace_id: '18962', simple: { limit: 120, period: 60 } },
  { name: 'HOST_LIMIT', namespace_id: '18963', simple: { limit: 600, period: 60 } },
  { name: 'HOOK_LIMIT', namespace_id: '18964', simple: { limit: 120, period: 60 } }
]
