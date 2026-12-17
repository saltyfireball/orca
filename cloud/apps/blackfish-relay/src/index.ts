// Blackfish Cloud phone relay: upstream's Cloudflare relay (cloud/apps/relay-edge), unchanged, run
// on its object backend (each host's credentials and assignment in its own Durable Object, no
// Postgres) with its edge-native director turned on, so one Worker is the whole relay: the director
// hostname answers assign, resolve and invite moves, and the cell hostname carries the sockets.
// What makes it Blackfish is configuration only (wrangler.jsonc and the deploy-time vars), plus one
// log line per assign and per connection (BAD-1930), so Workers Logs shows who got through.
import edge from '../../relay-edge/src/index'
import type { Env } from '../../relay-edge/src/env'
import { relayLogKind, relayLogLine } from './log'

export { HostRelay, SpliceRelay, UserHosts } from '../../relay-edge/src/index'

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const kind = relayLogKind(request.method, new URL(request.url).pathname)
    if (!kind) { return edge.fetch(request, env) }
    const response = await edge.fetch(request, env)
    console.log(relayLogLine(kind, response.status))
    return response
  }
} satisfies ExportedHandler<Env>
