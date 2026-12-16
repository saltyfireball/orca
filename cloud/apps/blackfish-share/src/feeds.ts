// The static feeds the desktop polls, bundled from feeds/ at deploy time: what's new (nudge and
// changelog) and the plugin install counts and kill list. The kill list is how a revoked plugin
// is removed from every install: edit feeds/plugins/kill-list.json, move generatedAt forward
// (a client keeps the newest list it has seen) and deploy.
import killList from '../feeds/plugins/kill-list.json'
import stats from '../feeds/plugins/stats.json'
import changelog from '../feeds/whats-new/changelog.json'
import nudge from '../feeds/whats-new/nudge.json'

export const FEEDS: Record<string, unknown> = {
  '/whats-new/nudge.json': nudge,
  '/whats-new/changelog.json': changelog,
  '/plugins/stats.json': stats,
  '/plugins/kill-list.json': killList
}

export function feedResponse(request: Request, path: string): Response | null {
  const feed = FEEDS[path]
  if (feed === undefined || (request.method !== 'GET' && request.method !== 'HEAD')) {
    return null
  }
  return new Response(request.method === 'HEAD' ? null : JSON.stringify(feed), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=300',
      'access-control-allow-origin': '*',
      'x-content-type-options': 'nosniff'
    }
  })
}
