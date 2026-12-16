// A host's side of the contract, as plain requests, for this package's tests.
import { CONNECTOR_PATHS } from '../../../packages/connector-contract/src/connector-endpoints'
import { ConnectorPollResponseSchema } from '../../../packages/connector-contract/src/delivery-messages'

export function helloBody(triggers: unknown[], features = ['trigger']) {
  return {
    v: 1,
    contract: 1,
    hostName: 'test-host',
    platform: 'linux',
    runtime: 'desktop',
    orcaVersion: '1.0.0',
    agents: [],
    projects: [],
    promptKinds: [],
    features,
    sources: ['slack', 'linear', 'github'],
    triggers,
    triggersTruncated: false
  }
}

export function rule(id: string, source: string, event: string, extra: Record<string, unknown> = {}) {
  return { id, automationId: `auto-${id}`, botId: 'bot-1', source, event, graceMinutes: 60, ...extra }
}

export function hostApi(origin: string, token: string) {
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
    const text = await response.text()
    return { status: response.status, json: text ? (JSON.parse(text) as unknown) : undefined }
  }
  return {
    call,
    async hello(triggers: unknown[]): Promise<number> {
      const answer = await call('PUT', CONNECTOR_PATHS.hello, helloBody(triggers))
      if (answer.status !== 200) {
        throw new Error(`hello ${answer.status} ${JSON.stringify(answer.json)}`)
      }
      return (answer.json as { helloRev: number }).helloRev
    },
    async poll(helloRev: number) {
      const answer = await call('POST', CONNECTOR_PATHS.poll, { v: 1, helloRev })
      if (answer.status !== 200) {
        return { status: answer.status, json: answer.json, body: null }
      }
      // Every answer must read as the desktop reads it.
      return { status: 200, json: answer.json, body: ConnectorPollResponseSchema.parse(answer.json) }
    },
    ack(helloRev: number, acks: unknown[]) {
      return call('POST', CONNECTOR_PATHS.acks, { v: 1, helloRev, acks })
    }
  }
}
