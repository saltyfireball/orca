// The few pages a person sees in the browser. Every value is escaped; no script runs on them.
const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' http://127.0.0.1:* http://localhost:* http://[::1]:*; frame-ancestors 'none'"
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/** `body` is trusted markup built by the caller with escapeHtml for every value. */
export function page(title: string, body: string, status = 200): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#1b1f24}h1{font-size:1.4rem}code{font-size:1.2rem;letter-spacing:.1em}button,a.button{font:inherit;padding:.5rem 1rem;margin-right:.5rem;border-radius:6px;border:1px solid #888;background:#f4f4f4;color:inherit;text-decoration:none;cursor:pointer}button.primary{background:#1f6feb;color:#fff;border-color:#1f6feb}</style></head>
<body><h1>${escapeHtml(title)}</h1>${body}</body></html>`
  return new Response(html, { status, headers: PAGE_HEADERS })
}

export function errorPage(message: string, status = 400): Response {
  return page('Blackfish sign-in', `<p>${escapeHtml(message)}</p><p>Return to Blackfish and start the sign-in again.</p>`, status)
}
