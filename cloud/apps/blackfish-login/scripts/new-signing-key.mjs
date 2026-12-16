// Prints a new ES256 private JWK for the SIGNING_KEY secret. Pipe it straight in, never to a file:
//   node scripts/new-signing-key.mjs | npx wrangler secret put SIGNING_KEY --env production
import { generateKeyPairSync, randomUUID } from 'node:crypto'

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const jwk = privateKey.export({ format: 'jwk' })
process.stdout.write(JSON.stringify({ ...jwk, kid: randomUUID(), alg: 'ES256' }))
