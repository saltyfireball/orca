// Response helpers. Every API answer is JSON and never cached; an error carries a stable `error` code.
const NO_STORE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...NO_STORE, ...headers }
  })
}

export function fail(
  status: number,
  error: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {}
): Response {
  return json({ error, ...extra }, status, headers)
}

export function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { location, ...NO_STORE, 'referrer-policy': 'no-referrer' } })
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly headers: Record<string, string> = {}
  ) {
    super(code)
  }
}

/** The JSON body as an object; anything else (bad JSON, an array, too big) is a 400. */
export async function readJsonBody(request: Request, maxBytes = 16 * 1024): Promise<Record<string, unknown>> {
  const text = await request.text()
  if (text.length > maxBytes) {
    throw new HttpError(413, 'body_too_large')
  }
  let value: unknown
  try {
    value = text ? JSON.parse(text) : {}
  } catch {
    throw new HttpError(400, 'invalid_json')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'invalid_json')
  }
  return value as Record<string, unknown>
}

export function readBearer(request: Request): string | null {
  return /^Bearer ([^\s]+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? null
}
