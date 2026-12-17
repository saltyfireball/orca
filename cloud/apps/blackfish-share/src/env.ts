export type Env = {
  DB: D1Database
  BLOBS: R2Bucket
  /** The share host's own origin, used in every link it hands out (https://share.<domain>). */
  PUBLIC_ORIGIN: string
  /** The feeds host (https://feeds.<domain>); requests to it serve only the feeds. */
  FEEDS_HOSTNAME?: string
  /** The login service (https://login.<domain>): issuer, audience and the JWKS address of the tokens it accepts. */
  AUTH_ISSUER: string
  AUTH_AUDIENCE: string
  AUTH_JWKS_URL?: string
  /** Local tests only: a JWKS JSON document used instead of AUTH_JWKS_URL. */
  AUTH_JWKS?: string
  /** Days an artifact link lives after its last update. */
  ARTIFACT_TTL_DAYS?: string
  /** Artifact creates and updates each account may make per hour. */
  ARTIFACT_WRITES_PER_HOUR?: string
  /** BAD-1914: upstream's plugin kill list, merged into the served one; tests point it elsewhere. */
  UPSTREAM_KILL_LIST_URL?: string
}

export function numberVar(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}
