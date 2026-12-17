// The static feeds the desktop polls, bundled from feeds/ at deploy time: what's new (nudge and
// changelog) and the plugin install counts and kill list. The kill list is how a revoked plugin
// is removed from every install: edit feeds/plugins/kill-list.json, move generatedAt forward
// (a client keeps the newest list it has seen) and deploy.
// BAD-1914: the kill list served is Blackfish's own entries plus upstream's live list
// (killListFeed), so a plugin upstream revokes is revoked on the Blackfish provider too.
import killList from '../feeds/plugins/kill-list.json'
import type { Env } from './env'
import { mergeKillLists, upstreamKillList, type KillList } from './kill-list-upstream'
import stats from '../feeds/plugins/stats.json'
import changelog from '../feeds/whats-new/changelog.json'
import nudge from '../feeds/whats-new/nudge.json'

export const FEEDS: Record<string, unknown> = {
  '/whats-new/nudge.json': nudge,
  '/whats-new/changelog.json': changelog,
  '/plugins/stats.json': stats,
  '/plugins/kill-list.json': killList
}

export async function feedResponse(
  request: Request,
  path: string,
  env: Pick<Env, 'UPSTREAM_KILL_LIST_URL'> = {}
): Promise<Response | null> {
  const stored = FEEDS[path]
  if (stored === undefined || (request.method !== 'GET' && request.method !== 'HEAD')) {
    return null
  }
  const feed =
    path === '/plugins/kill-list.json'
      ? mergeKillLists(killList as KillList, await upstreamKillList(env.UPSTREAM_KILL_LIST_URL))
      : stored
  return new Response(request.method === 'HEAD' ? null : JSON.stringify(feed), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=300',
      'access-control-allow-origin': '*',
      'x-content-type-options': 'nosniff'
    }
  })
}
