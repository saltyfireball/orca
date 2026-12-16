// Deploys the login Worker: finds (or creates) its D1 database, writes the generated config to a
// temporary folder outside the repo, applies the migrations and deploys. Wrangler reads
// CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID from the environment. `--dry-run` builds and checks
// the bundle without publishing or touching the database.
//   BLACKFISH_CLOUD_DOMAIN=... BLACKFISH_LOGIN_ALLOWED_USERS=... BLACKFISH_LOGIN_GITHUB_CLIENT_ID=... \
//     node scripts/deploy.mjs [--dry-run]
// Secrets are separate, from stdin: SIGNING_KEY (node scripts/new-signing-key.mjs | wrangler secret put
// SIGNING_KEY --name blackfish-login) and GITHUB_CLIENT_SECRET.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DATABASE_NAME, deployConfig } from './deploy-config.mjs'

const appDir = join(import.meta.dirname, '..')
const dryRun = process.argv.includes('--dry-run')
const wrangler = (args, options = {}) =>
  execFileSync('pnpm', ['exec', 'wrangler', ...args], { cwd: appDir, encoding: 'utf8', ...options })

function databaseId() {
  if (dryRun) {
    return '00000000-0000-0000-0000-000000000000'
  }
  const found = JSON.parse(wrangler(['d1', 'list', '--json'])).find((db) => db.name === DATABASE_NAME)
  if (found) {
    return found.uuid
  }
  wrangler(['d1', 'create', DATABASE_NAME], { stdio: 'inherit' })
  return JSON.parse(wrangler(['d1', 'list', '--json'])).find((db) => db.name === DATABASE_NAME).uuid
}

const config = deployConfig(process.env, databaseId(), appDir)
const dir = mkdtempSync(join(tmpdir(), 'blackfish-login-deploy-'))
const file = join(dir, 'wrangler.json')
writeFileSync(file, JSON.stringify(config, null, 2))
try {
  if (dryRun) {
    wrangler(['deploy', '--config', file, '--dry-run', '--outdir', join(dir, 'out')], { stdio: 'inherit' })
  } else {
    wrangler(['d1', 'migrations', 'apply', DATABASE_NAME, '--remote', '--config', file], { stdio: 'inherit' })
    wrangler(['deploy', '--config', file], { stdio: 'inherit' })
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
