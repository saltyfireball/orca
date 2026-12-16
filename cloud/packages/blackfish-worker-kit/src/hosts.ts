// Blackfish Cloud hosts (docs/blackfish-cloud.md). Every service is https://<service>.<domain>; the
// domain is configuration (BLACKFISH_CLOUD_DOMAIN at deploy, a Worker var at run time), never a
// literal in this repository. The desktop keeps the same service list in
// src/shared/fork/stably-cloud.ts (FORK_CLOUD_SERVICES); a fork test checks they match.

export type BlackfishService = 'login' | 'connector' | 'share' | 'push' | 'relay' | 'feeds'

export const BLACKFISH_SERVICES: readonly BlackfishService[] = ['login', 'connector', 'share', 'push', 'relay', 'feeds']

const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/

/** A bare lowercase domain name (example.test); throws for anything else. */
export function blackfishDomain(value: string | undefined): string {
  const domain = (value ?? '').trim().toLowerCase().replace(/\.$/, '')
  if (!DOMAIN.test(domain)) {
    throw new Error('BLACKFISH_CLOUD_DOMAIN must be a bare domain name such as example.test')
  }
  return domain
}

/** A host under the domain from its label(s): relay-cell gives relay-cell.<domain>. */
export function blackfishHost(label: string, domain: string): string {
  if (!label.split('.').every((part) => LABEL.test(part))) {
    throw new Error(`not a host label: ${label}`)
  }
  return `${label}.${blackfishDomain(domain)}`
}

/** The service's production hostname: <service>.<domain>. */
export function blackfishHostname(service: BlackfishService, domain: string): string {
  return blackfishHost(service, domain)
}

/** The service's origin: https://<service>.<domain>. */
export function blackfishServiceUrl(service: BlackfishService, domain: string): string {
  return `https://${blackfishHostname(service, domain)}`
}

/** The issuer every Blackfish token carries: the login service's origin. */
export function blackfishIssuer(domain: string): string {
  return blackfishServiceUrl('login', domain)
}

/** Where the login service publishes the public keys its tokens are signed with. */
export function blackfishJwksUrl(domain: string): string {
  return `${blackfishIssuer(domain)}/.well-known/jwks.json`
}

/** The Worker's script name on Cloudflare: blackfish-<service>. */
export function blackfishWorkerName(service: BlackfishService): string {
  return `blackfish-${service}`
}
