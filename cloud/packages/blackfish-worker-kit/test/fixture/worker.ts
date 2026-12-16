// A fixture Worker for the kit's own tests: checks the bearer token with the shared helper, inside
// workerd, and answers with the account it names.
import { blackfishIssuer, unauthorized, verifyBearer } from '../../src/index'

type Env = { DOMAIN: string; JWKS: string; AUDIENCE: string; PURPOSE?: string }

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const checked = await verifyBearer(request, {
      issuer: blackfishIssuer(env.DOMAIN),
      audience: env.AUDIENCE,
      keys: { jwks: JSON.parse(env.JWKS) },
      ...(env.PURPOSE ? { purpose: env.PURPOSE } : {})
    })
    if (!checked.ok) {
      return unauthorized(checked.reason)
    }
    return Response.json({ account: checked.account })
  }
} satisfies ExportedHandler<Env>
