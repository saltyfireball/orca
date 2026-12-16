#!/usr/bin/env node
// Deploys the connector Worker to connector.<domain>:
//   BLACKFISH_CLOUD_DOMAIN=<domain> CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... node scripts/deploy.mjs [--dry-run]
// Finds (or creates) the D1 database, writes the production config under .wrangler/deploy (ignored
// by git), checks it, sets any of the Worker's secrets present in the environment, and deploys.
// --dry-run stops after writing and checking the config. Nothing it prints carries a secret.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { D1_NAME, productionConfig } from './deploy-config.mjs'

const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const wrangler = join(packageDir, 'node_modules', '.bin', 'wrangler')
const dryRun = process.argv.includes('--dry-run')
const SECRET_NAMES = [
  'ADMIN_TOKEN',
  'GITHUB_WEBHOOK_SECRET',
  'GITHUB_APP_SLUG',
  'GITHUB_APP_BOT_USER_ID',
  'LINEAR_WEBHOOK_SECRET',
  'SLACK_SIGNING_SECRET',
  // BAD-1893: connect trips, replies posted back to the sources.
  'TOKEN_KEY',
  'GITHUB_APP_ID',
  'GITHUB_APP_PRIVATE_KEY',
  'GITHUB_APP_CLIENT_ID',
  'GITHUB_APP_CLIENT_SECRET',
  'LINEAR_CLIENT_ID',
  'SLACK_CLIENT_ID',
  'SLACK_CLIENT_SECRET'
]

function run(args, input) {
  return execFileSync(wrangler, args, { cwd: packageDir, encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'inherit'] })
}

function stripJsonComments(text) {
  return text.replace(/^\s*\/\/.*$/gm, '')
}

function d1Id() {
  if (process.env.BLACKFISH_CONNECTOR_D1_ID) {
    return process.env.BLACKFISH_CONNECTOR_D1_ID
  }
  if (dryRun) {
    return '00000000-0000-4000-8000-000000000000'
  }
  const listed = JSON.parse(run(['d1', 'list', '--json']))
  const found = listed.find((database) => database.name === D1_NAME)
  if (found) {
    return found.uuid
  }
  run(['d1', 'create', D1_NAME])
  return JSON.parse(run(['d1', 'list', '--json'])).find((database) => database.name === D1_NAME).uuid
}

const base = JSON.parse(stripJsonComments(readFileSync(join(packageDir, 'wrangler.jsonc'), 'utf8')))
const outDir = join(packageDir, '.wrangler', 'deploy')
mkdirSync(outDir, { recursive: true })
const config = productionConfig(base, { domain: process.env.BLACKFISH_CLOUD_DOMAIN, d1Id: d1Id(), fromDir: '../..' })
const configPath = join(outDir, 'wrangler.production.json')
writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`)
console.log(`config written and checked: ${configPath}`)
if (dryRun) {
  process.exit(0)
}
run(['deploy', '-c', configPath])
const secrets = Object.fromEntries(SECRET_NAMES.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])))
if (Object.keys(secrets).length > 0) {
  run(['secret', 'bulk', '-c', configPath], JSON.stringify(secrets))
  console.log(`secrets set: ${Object.keys(secrets).join(', ')}`)
}
console.log('deployed')
