import { generateKeyPairSync, verify } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { ascToken, ensureBundleId, findAppRecord } from '../../../scripts/fork/asc-app-record.mjs'

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()

type AscBody = {
  data: {
    attributes: Record<string, string>
    relationships: { bundleId: { data: { id: string } } }
  }
}
type Call = { method: string; url: string; body?: AscBody }
type Bundle = { id: string; identifier: string; capabilities: string[] }

function fakeAsc(state: { bundles: Bundle[]; apps: string[] }) {
  const calls: Call[] = []
  const fetchImpl = async (url: string, init: RequestInit) => {
    const body: AscBody = init.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ method: String(init.method), url, body })
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
    const u = new URL(url)
    if (u.pathname === '/v1/bundleIds' && init.method === 'GET') {
      const prefix = u.searchParams.get('filter[identifier]') ?? ''
      const bundles = state.bundles.filter((b) => b.identifier.startsWith(prefix))
      return json({
        data: bundles.map((b) => ({
          id: b.id,
          attributes: { identifier: b.identifier },
          relationships: {
            bundleIdCapabilities: {
              data: b.capabilities.map((c) => ({
                type: 'bundleIdCapabilities',
                id: `${b.id}_${c}`
              }))
            }
          }
        })),
        included: bundles.flatMap((b) =>
          b.capabilities.map((c) => ({
            type: 'bundleIdCapabilities',
            id: `${b.id}_${c}`,
            attributes: { capabilityType: c }
          }))
        )
      })
    }
    if (u.pathname === '/v1/bundleIds' && init.method === 'POST') {
      const made = {
        id: `B${state.bundles.length}`,
        identifier: body.data.attributes.identifier,
        capabilities: []
      }
      state.bundles.push(made)
      return json({ data: { id: made.id, attributes: { identifier: made.identifier } } }, 201)
    }
    if (u.pathname === '/v1/bundleIdCapabilities' && init.method === 'POST') {
      const bundle = state.bundles.find((b) => b.id === body.data.relationships.bundleId.data.id)
      if (!bundle || bundle.capabilities.includes(body.data.attributes.capabilityType)) {
        return json({ errors: [{ detail: 'conflict' }] }, 409)
      }
      bundle.capabilities.push(body.data.attributes.capabilityType)
      return json({ data: {} }, 201)
    }
    if (u.pathname === '/v1/apps' && init.method === 'GET') {
      const bundleId = u.searchParams.get('filter[bundleId]')
      return json({
        data: state.apps
          .filter((id) => id === bundleId)
          .map((id, i) => ({ id: String(100 + i), attributes: { bundleId: id } }))
      })
    }
    return json({ errors: [{ detail: "The resource 'apps' does not allow 'CREATE'" }] }, 403)
  }
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch }
}

describe('asc-app-record', () => {
  it('signs an ES256 App Store Connect token', () => {
    const token = ascToken({ keyId: 'KEY123', issuerId: 'issuer-1', keyPem, now: 1_000_000 })
    const [header, payload, signature] = token.split('.')
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({
      alg: 'ES256',
      kid: 'KEY123',
      typ: 'JWT'
    })
    expect(JSON.parse(Buffer.from(payload, 'base64url').toString())).toEqual({
      iss: 'issuer-1',
      iat: 1000,
      exp: 1900,
      aud: 'appstoreconnect-v1'
    })
    const ok = verify(
      'sha256',
      Buffer.from(`${header}.${payload}`),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url')
    )
    expect(ok).toBe(true)
  })

  it('registers a missing bundle id, even when a longer one shares its prefix, and turns on its capabilities', async () => {
    const state = {
      bundles: [{ id: 'W', identifier: 'example.cloud.blackfish.Widgets', capabilities: [] }],
      apps: []
    }
    const { calls, fetchImpl } = fakeAsc(state)
    const result = await ensureBundleId({
      token: 't',
      bundleId: 'example.cloud.blackfish',
      name: 'Blackfish',
      capabilities: ['PUSH_NOTIFICATIONS', 'APP_GROUPS'],
      fetchImpl
    })
    expect(result).toEqual({ created: true, enabled: ['PUSH_NOTIFICATIONS', 'APP_GROUPS'] })
    expect(calls[1].body?.data).toEqual({
      type: 'bundleIds',
      attributes: { identifier: 'example.cloud.blackfish', name: 'Blackfish', platform: 'IOS' }
    })
    expect(
      state.bundles.find((b) => b.identifier === 'example.cloud.blackfish')?.capabilities
    ).toEqual(['PUSH_NOTIFICATIONS', 'APP_GROUPS'])
    expect(state.bundles[0].capabilities).toEqual([])
  })

  it('changes nothing on a bundle id that has its capabilities, and finds the app record', async () => {
    const state = {
      bundles: [
        { id: 'A', identifier: 'example.cloud.blackfish', capabilities: ['PUSH_NOTIFICATIONS'] }
      ],
      apps: ['example.cloud.blackfish']
    }
    const { calls, fetchImpl } = fakeAsc(state)
    const result = await ensureBundleId({
      token: 't',
      bundleId: 'example.cloud.blackfish',
      name: 'Blackfish',
      capabilities: ['PUSH_NOTIFICATIONS'],
      fetchImpl
    })
    expect(result).toEqual({ created: false, enabled: [] })
    expect(
      await findAppRecord({ token: 't', bundleId: 'example.cloud.blackfish', fetchImpl })
    ).toBe('100')
    expect(calls.map((c) => c.method)).toEqual(['GET', 'GET'])
  })

  it('reports no app record as null', async () => {
    const { fetchImpl } = fakeAsc({ bundles: [], apps: ['other.app'] })
    expect(
      await findAppRecord({ token: 't', bundleId: 'example.cloud.blackfish', fetchImpl })
    ).toBeNull()
  })
})
