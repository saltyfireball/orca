// The login Worker's rate limits (BAD-1895, docs/blackfish-cloud.md): Cloudflare rate-limit bindings,
// counted per location over a 60 s window. The one list: the deploy config, wrangler.jsonc (checked
// by test/rate-limit.test.ts) and the test harness all read it. A namespace id is account-wide, so
// these stay clear of upstream's Workers (1000, 1001).
//
// SIGN_IN_IP_LIMIT: browser legs per IP (authorize, GitHub's return, the server sign-in pages). A
//   person signs in a few times a minute at most.
// TOKEN_IP_LIMIT: API calls per IP (code exchange, refresh, server sign-in requests and polls, the
//   signed-in routes). Many hosts can share one address, and a poll comes every 5 s.
// ACCOUNT_LIMIT: per account, across every route that knows the account (signed-in routes, refresh,
//   code exchange, GitHub's return).
export const RATE_LIMITS = [
  { name: 'SIGN_IN_IP_LIMIT', namespace_id: '18951', simple: { limit: 30, period: 60 } },
  { name: 'TOKEN_IP_LIMIT', namespace_id: '18952', simple: { limit: 240, period: 60 } },
  { name: 'ACCOUNT_LIMIT', namespace_id: '18953', simple: { limit: 120, period: 60 } }
]
