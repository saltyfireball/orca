// Deploys the share Worker to share.<domain> and feeds.<domain>. The domain comes from
// BLACKFISH_CLOUD_DOMAIN (never the repo); the config wrangler deploys is generated next to
// wrangler.jsonc as .wrangler-deploy.jsonc (git-ignored) and checked before use.
//
//   BLACKFISH_CLOUD_DOMAIN=<domain> CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... \
//     node scripts/deploy.mjs [--dry-run]
//
// It creates the D1 database and R2 bucket when missing, applies the D1 migrations, then deploys.
// --dry-run writes and checks the config and runs `wrangler deploy --dry-run` (no account needed).
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const WRANGLER = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js')
const OUT = path.join(ROOT, '.wrangler-deploy.jsonc')
const NAME = 'blackfish-share'
const DOMAIN_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

function wrangler(args, options = {}) {
  return execFileSync(process.execPath, [WRANGLER, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: options.capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' }
  })
}

/** The deployed config for `domain`: wrangler.jsonc's shape with real names, routes and vars. */
export function deployConfig(domain, databaseId) {
  return {
    $schema: 'node_modules/wrangler/config-schema.json',
    name: NAME,
    main: 'src/index.ts',
    compatibility_date: '2026-11-01',
    workers_dev: false,
    preview_urls: false,
    routes: [
      { pattern: `share.${domain}`, custom_domain: true },
      { pattern: `feeds.${domain}`, custom_domain: true }
    ],
    triggers: { crons: ['17 * * * *'] },
    d1_databases: [{ binding: 'DB', database_name: NAME, database_id: databaseId, migrations_dir: 'migrations' }],
    r2_buckets: [{ binding: 'BLOBS', bucket_name: NAME }],
    vars: {
      PUBLIC_ORIGIN: `https://share.${domain}`,
      FEEDS_HOSTNAME: `feeds.${domain}`,
      AUTH_ISSUER: `https://login.${domain}`,
      AUTH_AUDIENCE: 'orca-share',
      AUTH_JWKS_URL: `https://login.${domain}/.well-known/jwks.json`,
      ARTIFACT_TTL_DAYS: '30',
      ARTIFACT_WRITES_PER_HOUR: '120'
    }
  }
}

/** Refuses a config whose first route is not share.<domain>, with routes off the domain, or workers.dev. */
export function checkDeployConfig(config, domain) {
  const routes = config.routes ?? []
  if (routes[0]?.pattern !== `share.${domain}`) {
    throw new Error(`first route must be share.${domain}`)
  }
  for (const route of routes) {
    const host = String(route.pattern).split('/')[0]
    if (host !== domain && !host.endsWith(`.${domain}`)) {
      throw new Error(`route ${route.pattern} is not on ${domain}`)
    }
    if (host.endsWith('workers.dev')) {
      throw new Error('workers.dev routes are refused')
    }
  }
  if (config.workers_dev !== false) {
    throw new Error('workers_dev must be false')
  }
}

function databaseId(dryRun) {
  if (dryRun) {
    return '00000000-0000-0000-0000-000000000000'
  }
  const find = () =>
    JSON.parse(wrangler(['d1', 'list', '--json'], { capture: true })).find((db) => db.name === NAME)
  let found = find()
  if (!found) {
    wrangler(['d1', 'create', NAME])
    found = find()
  }
  return found.uuid
}

function ensureBucket() {
  const listed = wrangler(['r2', 'bucket', 'list'], { capture: true })
  if (!new RegExp(`name:\\s+${NAME}\\s*$`, 'm').test(listed)) {
    wrangler(['r2', 'bucket', 'create', NAME])
  }
}

async function main() {
  const domain = (process.env.BLACKFISH_CLOUD_DOMAIN ?? '').trim().toLowerCase()
  if (!DOMAIN_PATTERN.test(domain)) {
    throw new Error('Set BLACKFISH_CLOUD_DOMAIN to the Blackfish domain.')
  }
  const dryRun = process.argv.includes('--dry-run')
  if (!dryRun) {
    ensureBucket()
  }
  const config = deployConfig(domain, databaseId(dryRun))
  checkDeployConfig(config, domain)
  writeFileSync(OUT, `${JSON.stringify(config, null, 2)}\n`)
  JSON.parse(readFileSync(OUT, 'utf8'))
  if (dryRun) {
    wrangler(['deploy', '--config', OUT, '--dry-run', '--outdir', path.join(ROOT, '.wrangler', 'dry-run')])
    return
  }
  wrangler(['d1', 'migrations', 'apply', NAME, '--remote', '--config', OUT])
  wrangler(['deploy', '--config', OUT])
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main()
}
