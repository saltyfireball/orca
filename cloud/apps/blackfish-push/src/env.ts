import type { PushHost } from './push-host'
import type { PushPhone } from './push-phone'

export type Env = {
  PUSH_HOST: DurableObjectNamespace<PushHost>
  PUSH_PHONE: DurableObjectNamespace<PushPhone>
  // Per-source limit on unauthenticated challenge and session calls. Unbound: nothing is limited.
  UNAUTH_LIMITER?: RateLimit
  // The origin desktops dial (bound into the host proof transcript): https://push.<domain> deployed.
  PUBLIC_URL: string
  // The iPhone app's bundle id (the APNs topic).
  APNS_TOPIC: string
  // APNs token-auth key (secrets): the .p8 PEM, its key id and the Apple team id. All three or none;
  // with none, iPhone deliveries fail as not configured (registration still works).
  APNS_KEY?: string
  APNS_KEY_ID?: string
  APNS_TEAM_ID?: string
  // Tests only: a stand-in APNs origin used for both environments instead of Apple's hosts.
  APNS_ORIGIN?: string
}

export type ApnsCredentials = { keyPem: string; keyId: string; teamId: string }

export function apnsCredentials(env: Env): ApnsCredentials | null {
  const keyPem = env.APNS_KEY?.trim()
  const keyId = env.APNS_KEY_ID?.trim()
  const teamId = env.APNS_TEAM_ID?.trim()
  return keyPem && keyId && teamId ? { keyPem, keyId, teamId } : null
}

export function publicOrigin(env: Env): string {
  const url = new URL(env.PUBLIC_URL)
  if (url.origin !== env.PUBLIC_URL) {
    throw new Error('blackfish_push_config_public_url')
  }
  return url.origin
}
