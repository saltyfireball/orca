// Deploys one Blackfish Worker to production (docs/blackfish-cloud.md, "Deploy"). Node only; run from
// the app's folder:
//
//   BLACKFISH_CLOUD_DOMAIN=<domain> tsx ../../packages/blackfish-worker-kit/src/deploy.ts <service> \
//     [--extra-host <label>]... [--var NAME=VALUE]... [--dry-run]
//
// It reads the checked-in wrangler.jsonc (which names no host), checks it, adds the production routes
// for <service>.<domain> and each extra host (<label>.<domain>), and the production vars given with
// --var (BAD-1891), where {domain} stands for the domain and {domain-reversed} for it reversed
// (example.test gives test.example), so a var that names a host is written without the domain in the
// repository. It then checks the generated config, writes
// it beside wrangler.jsonc (so relative paths still resolve; git ignores it), runs
// `wrangler deploy --env production` on it and removes it. CLOUDFLARE_API_TOKEN and
// CLOUDFLARE_ACCOUNT_ID come from the environment, as wrangler reads them.
import { spawnSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BLACKFISH_SERVICES, blackfishDomain, blackfishHost, type BlackfishService } from './hosts'
import { checkBlackfishDeployConfig, checkBlackfishWranglerConfig, parseJsonc } from './wrangler-conventions'

export const GENERATED_DEPLOY_CONFIG = '.wrangler-deploy.generated.json'

export type DeployPlan = { configPath: string; wranglerArgs: string[] }

/** Builds, checks and writes the production config; throws naming every broken rule. */
export function prepareBlackfishDeploy(options: {
  dir: string
  service: BlackfishService
  domain: string | undefined
  extraHosts?: string[]
  vars?: Record<string, string>
  dryRun?: boolean
}): DeployPlan {
  const domain = blackfishDomain(options.domain)
  const source = parseJsonc(readFileSync(join(options.dir, 'wrangler.jsonc'), 'utf8')) as Record<string, any>
  const sourceProblems = checkBlackfishWranglerConfig(source, options.service)
  if (sourceProblems.length > 0) {
    throw new Error(`wrangler.jsonc breaks the Blackfish conventions:\n${sourceProblems.join('\n')}`)
  }
  const hosts = [options.service, ...(options.extraHosts ?? [])].map((label) => blackfishHost(label, domain))
  const generated = {
    ...source,
    env: {
      ...source.env,
      production: {
        ...source.env.production,
        vars: { ...source.env.production.vars, ...deployVars(options.vars ?? {}, domain) },
        routes: hosts.map((pattern) => ({ pattern, custom_domain: true }))
      }
    }
  }
  const problems = checkBlackfishDeployConfig(generated, options.service, domain)
  if (problems.length > 0) {
    throw new Error(`the generated deploy config breaks the route rules:\n${problems.join('\n')}`)
  }
  const configPath = join(options.dir, GENERATED_DEPLOY_CONFIG)
  writeFileSync(configPath, `${JSON.stringify(generated, null, 2)}\n`)
  return {
    configPath,
    wranglerArgs: ['deploy', '--config', configPath, '--env', 'production', ...(options.dryRun ? ['--dry-run'] : [])]
  }
}

/** The --var values with {domain} and {domain-reversed} filled in. */
export function deployVars(vars: Record<string, string>, domain: string): Record<string, string> {
  const reversed = domain.split('.').reverse().join('.')
  return Object.fromEntries(
    Object.entries(vars).map(([name, value]) => [
      name,
      value.replaceAll('{domain-reversed}', reversed).replaceAll('{domain}', domain)
    ])
  )
}

export function parseDeployArgs(argv: string[]): {
  service: BlackfishService
  extraHosts: string[]
  vars: Record<string, string>
  dryRun: boolean
} {
  const [service, ...rest] = argv
  if (!BLACKFISH_SERVICES.includes(service as BlackfishService)) {
    throw new Error(
      `usage: deploy.ts <${BLACKFISH_SERVICES.join('|')}> [--extra-host <label>]... [--var NAME=VALUE]... [--dry-run]`
    )
  }
  const extraHosts: string[] = []
  const vars: Record<string, string> = {}
  let dryRun = false
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--dry-run') {
      dryRun = true
    } else if (rest[i] === '--extra-host' && rest[i + 1]) {
      extraHosts.push(rest[i + 1]!)
      i += 1
    } else if (rest[i] === '--var' && /^[A-Z][A-Z0-9_]*=/.test(rest[i + 1] ?? '')) {
      const [name, ...value] = rest[i + 1]!.split('=')
      vars[name!] = value.join('=')
      i += 1
    } else {
      throw new Error(`unknown argument: ${rest[i]}`)
    }
  }
  return { service: service as BlackfishService, extraHosts, vars, dryRun }
}

function main(): number {
  const args = parseDeployArgs(process.argv.slice(2))
  const plan = prepareBlackfishDeploy({ dir: process.cwd(), domain: process.env.BLACKFISH_CLOUD_DOMAIN, ...args })
  try {
    const run = spawnSync('pnpm', ['exec', 'wrangler', ...plan.wranglerArgs], { stdio: 'inherit' })
    return run.status ?? 1
  } finally {
    rmSync(plan.configPath, { force: true })
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main()
}
