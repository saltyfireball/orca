export type RateLimitBinding = {
  name: 'SIGN_IN_IP_LIMIT' | 'TOKEN_IP_LIMIT' | 'ACCOUNT_LIMIT'
  namespace_id: string
  simple: { limit: number; period: 10 | 60 }
}

export declare const RATE_LIMITS: RateLimitBinding[]
