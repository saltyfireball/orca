export const TEST_ISSUER: string
export const TEST_AUDIENCE: string
export type LocalShareWorker = {
  origin: string
  logs: string[]
  token(
    sub: string,
    claims?: Record<string, unknown>,
    options?: { audience?: string; expiresIn?: string; key?: CryptoKey | Uint8Array }
  ): Promise<string>
  stop(): Promise<void>
}
export function startLocalShareWorker(options?: {
  vars?: Record<string, string>
  pickPorts?: (count: number) => Promise<number[]>
}): Promise<LocalShareWorker>
