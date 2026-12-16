// Small answers in the connector contract's shapes.
export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers }
  })
}

/** A refusal as the desktop reads it: `{ error }` with a contract code. */
export function refuse(status: number, error: string, message?: string): Response {
  return json(message ? { error, message } : { error }, status)
}

export const noContent = (): Response => new Response(null, { status: 204 })

/** The body as JSON, or null when it is not JSON or is over the cap. */
export async function readJson(request: Request, maxBytes: number): Promise<{ ok: true; value: unknown } | { ok: false; status: number }> {
  const text = await readText(request, maxBytes)
  if (text === null) {
    return { ok: false, status: 413 }
  }
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false, status: 400 }
  }
}

/** The raw body (signatures are over the exact bytes), or null past the cap. */
export async function readText(request: Request, maxBytes: number): Promise<string | null> {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (declared > maxBytes) {
    return null
  }
  const buffer = await request.arrayBuffer()
  return buffer.byteLength > maxBytes ? null : new TextDecoder().decode(buffer)
}
