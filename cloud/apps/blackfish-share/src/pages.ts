// Landing pages for skill and bot links (/skills/share/<id>, /bots/share/<id>): what the link
// holds and a button that opens it in Blackfish (orca://<kind>/share/<id>).
import type { Env } from './env'
import { escapeHtml } from './http'
import type { PackageKind } from './manifest'
import { shareLanding } from './packages'

const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
  'cache-control': 'no-store'
}

function page(title: string, body: string, status = 200): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>body{font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;max-width:620px;margin:4rem auto;padding:0 1rem;color:#1f2328}
.card{border:1px solid #d0d7de;border-radius:10px;padding:1.5rem}.muted{color:#656d76}
a.button{display:inline-block;margin-top:1rem;padding:.6rem 1.1rem;border-radius:8px;background:#1f6feb;color:#fff;text-decoration:none}
code{background:#f6f8fa;padding:2px 6px;border-radius:4px;word-break:break-all}
@media (prefers-color-scheme:dark){body{background:#0d1117;color:#e6edf3}.card{border-color:#30363d}.muted{color:#8d96a0}code{background:#161b22}}</style>
</head><body>${body}</body></html>`,
    { status, headers: HEADERS }
  )
}

export async function shareLandingPage(env: Env, kind: PackageKind, shareId: string): Promise<Response> {
  const noun = kind === 'bot' ? 'bot' : 'skill'
  const landing = await shareLanding(env, shareId, kind)
  if (!landing) {
    return page(
      'Link not found',
      `<div class="card"><h1>This link is not available</h1><p class="muted">The ${noun} link was stopped by its owner or does not exist.</p></div>`,
      404
    )
  }
  const path = `${kind === 'bot' ? 'bots' : 'skills'}/share/${shareId}`
  const webLink = `${env.PUBLIC_ORIGIN}/${path}`
  return page(
    landing.name,
    `<div class="card">
<p class="muted">Shared ${noun}${landing.publisher ? ` from ${escapeHtml(landing.publisher)}` : ''}</p>
<h1>${escapeHtml(landing.name)}</h1>
${landing.description ? `<p>${escapeHtml(landing.description)}</p>` : ''}
<a class="button" href="orca://${escapeHtml(path)}">Open in Blackfish</a>
<p class="muted">Or paste this link into Blackfish: <code>${escapeHtml(webLink)}</code></p>
</div>`
  )
}

export function homePage(): Response {
  return page(
    'Blackfish share',
    '<div class="card"><h1>Blackfish share</h1><p class="muted">Share links for pages, skills and bots published from Blackfish.</p></div>'
  )
}
