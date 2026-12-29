#!/usr/bin/env node
// Blackfish (BAD-1892): makes sure App Store Connect knows the Blackfish iPhone app before an upload.
// Registers the bundle id (App ID), and the widget extension's with --extension, turns on Push and
// App Groups, and reports whether the app record exists.
// Apple's API cannot create an app record: when it is missing, this prints the fields to enter on
// https://appstoreconnect.apple.com/apps and exits 3.
//
// Reads the App Store Connect API key from the environment: ASC_KEY_ID, ASC_ISSUER_ID and
// ASC_KEY_PATH (the .p8 file). Nothing secret is printed.
//   node scripts/fork/asc-app-record.mjs --bundle-id ID --name NAME [--extension SUFFIX]
import { createPrivateKey, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const API = 'https://api.appstoreconnect.apple.com/v1'

function base64url(value) {
  return Buffer.from(value).toString('base64url')
}

/** An App Store Connect API token: ES256 over the .p8 key, valid for 15 minutes. */
export function ascToken({ keyId, issuerId, keyPem, now = Date.now() }) {
  const iat = Math.floor(now / 1000)
  const header = base64url(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }))
  const payload = base64url(
    JSON.stringify({ iss: issuerId, iat, exp: iat + 15 * 60, aud: 'appstoreconnect-v1' })
  )
  const signature = sign('sha256', Buffer.from(`${header}.${payload}`), {
    key: createPrivateKey(keyPem),
    dsaEncoding: 'ieee-p1363'
  })
  return `${header}.${payload}.${signature.toString('base64url')}`
}

async function call(token, method, path, body, fetchImpl) {
  const response = await fetchImpl(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  })
  const text = await response.text()
  const json = text ? JSON.parse(text) : {}
  if (!response.ok) {
    const detail = (json.errors ?? []).map((e) => e.detail ?? e.title).join('; ')
    throw new Error(
      `App Store Connect ${method} ${path.split('?')[0]}: ${response.status} ${detail}`
    )
  }
  return json
}

/**
 * Registers the bundle id when missing and turns on the given capabilities (PUSH_NOTIFICATIONS,
 * APP_GROUPS, ...) it lacks. Returns { created, enabled } (enabled: the capabilities turned on now).
 * The API cannot create an App Group or tick one on an App ID: that stays a developer portal step.
 */
export async function ensureBundleId({
  token,
  bundleId,
  name,
  capabilities = /** @type {string[]} */ ([]),
  fetchImpl = fetch
}) {
  const query = `filter[identifier]=${encodeURIComponent(bundleId)}&filter[platform]=IOS&include=bundleIdCapabilities`
  const found = await call(token, 'GET', `/bundleIds?${query}`, null, fetchImpl)
  // filter[identifier] also matches longer ids that start with it (an extension's), so compare.
  let entry = (found.data ?? []).find((b) => b.attributes?.identifier === bundleId)
  let created = false
  if (!entry) {
    const made = await call(
      token,
      'POST',
      '/bundleIds',
      { data: { type: 'bundleIds', attributes: { identifier: bundleId, name, platform: 'IOS' } } },
      fetchImpl
    )
    entry = made.data
    created = true
  }
  const capabilityIds = new Set(
    (entry.relationships?.bundleIdCapabilities?.data ?? []).map((c) => c.id)
  )
  const have = new Set(
    (found.included ?? [])
      .filter((c) => c.type === 'bundleIdCapabilities' && capabilityIds.has(c.id))
      .map((c) => c.attributes?.capabilityType)
  )
  const enabled = []
  for (const capabilityType of capabilities) {
    if (have.has(capabilityType)) {
      continue
    }
    await call(
      token,
      'POST',
      '/bundleIdCapabilities',
      {
        data: {
          type: 'bundleIdCapabilities',
          attributes: { capabilityType },
          relationships: { bundleId: { data: { type: 'bundleIds', id: entry.id } } }
        }
      },
      fetchImpl
    )
    enabled.push(capabilityType)
  }
  return { created, enabled }
}

/** The App Store Connect app record's id for the bundle id, or null when there is none. */
export async function findAppRecord({ token, bundleId, fetchImpl = fetch }) {
  const apps = await call(
    token,
    'GET',
    `/apps?filter[bundleId]=${encodeURIComponent(bundleId)}`,
    null,
    fetchImpl
  )
  return (apps.data ?? []).find((a) => a.attributes?.bundleId === bundleId)?.id ?? null
}

function argValue(args, flag) {
  const i = args.indexOf(flag)
  return i === -1 ? undefined : args[i + 1]
}

async function main(args) {
  const bundleId = argValue(args, '--bundle-id')
  const name = argValue(args, '--name')
  const extension = argValue(args, '--extension')
  const { ASC_KEY_ID: keyId, ASC_ISSUER_ID: issuerId, ASC_KEY_PATH: keyPath } = process.env
  if (!bundleId || !name || !keyId || !issuerId || !keyPath) {
    console.error(
      'usage: ASC_KEY_ID=.. ASC_ISSUER_ID=.. ASC_KEY_PATH=.. asc-app-record.mjs --bundle-id ID --name NAME [--extension SUFFIX]'
    )
    return 2
  }
  const token = ascToken({ keyId, issuerId, keyPem: readFileSync(keyPath, 'utf8') })
  // The app takes pushes; with the widget extension both share an App Group.
  const ids = [
    { bundleId, name, capabilities: ['PUSH_NOTIFICATIONS', ...(extension ? ['APP_GROUPS'] : [])] },
    ...(extension
      ? [
          {
            bundleId: `${bundleId}.${extension}`,
            name: `${name} ${extension}`,
            capabilities: ['APP_GROUPS']
          }
        ]
      : [])
  ]
  for (const id of ids) {
    const { created, enabled } = await ensureBundleId({ token, ...id })
    console.log(
      `${created ? 'Registered' : 'Found'} bundle id ${id.bundleId}` +
        (enabled.length > 0 ? `, turned on ${enabled.join(', ')}.` : '.')
    )
  }
  const appId = await findAppRecord({ token, bundleId })
  if (appId) {
    console.log(`App record ${appId} exists for ${bundleId}.`)
    return 0
  }
  console.error(
    `No App Store Connect app record for ${bundleId}, and Apple's API cannot create one.\n` +
      `Create it at https://appstoreconnect.apple.com/apps (New App): platform iOS, name ${name},\n` +
      `bundle id ${bundleId}, SKU ${bundleId}, full access. Then run this again.`
  )
  return 3
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error.message)
      process.exit(1)
    }
  )
}
