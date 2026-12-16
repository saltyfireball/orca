// Fork (BAD-1887): checks that a build made with BLACKFISH_CLOUD_DOMAIN set carries it. The domain
// reaches the bundles only as a compile-time define (electron-vite for the app, esbuild for the
// orcad server), so a build step that drops the variable on the way ships an app that says
// "Blackfish Cloud is not configured" without failing anywhere. This reads the built output and
// fails such a build. It prints only "present" or "missing", never the domain.
//
//   node config/scripts/fork/cloud-domain-built.mjs <built dir>...
//
// With BLACKFISH_CLOUD_DOMAIN unset or empty there is nothing to check: it says so and passes.
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

// cleanForkCloudDomain's pattern (src/shared/fork/stably-cloud.ts): every bundle that reads the
// build's domain carries it, since blackfishCloudBuildDomain() passes the define through it.
export const DOMAIN_READER_MARKER = '[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$/'
const SCRIPT = /\.(?:c|m)?js$/

/** The domain a build with this env defines (as fork-build-defines.ts writes it), or null. */
export function builtCloudDomain(env = process.env) {
  const domain = env.BLACKFISH_CLOUD_DOMAIN?.trim().toLowerCase() ?? ''
  return domain === '' ? null : domain
}

function* scripts(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') {
        yield* scripts(path)
      }
    } else if (SCRIPT.test(entry.name)) {
      yield path
    }
  }
}

/**
 * The files under `dir` that read the build's domain, and which of them carry `domain` as a string
 * literal. The domain is present when there is at least one reader and every reader carries it.
 */
export function cloudDomainInOutput(dir, domain) {
  const literals = ['"', "'", '`'].map((quote) => `${quote}${domain}${quote}`)
  const readers = []
  const missing = []
  for (const path of scripts(dir)) {
    const text = readFileSync(path, 'utf8')
    if (!text.includes(DOMAIN_READER_MARKER)) {
      continue
    }
    readers.push(path)
    if (!literals.some((literal) => text.includes(literal))) {
      missing.push(path)
    }
  }
  return { readers, missing, present: readers.length > 0 && missing.length === 0 }
}

/** One line per dir ("<dir>: present" or "<dir>: missing (...)") and whether every dir passed. */
export function checkCloudDomainBuilt(dirs, env = process.env) {
  const domain = builtCloudDomain(env)
  if (domain === null) {
    return { ok: true, lines: ['BLACKFISH_CLOUD_DOMAIN is not set: no Blackfish domain to check'] }
  }
  const lines = []
  let ok = true
  for (const dir of dirs) {
    const found = cloudDomainInOutput(resolve(dir), domain)
    if (found.present) {
      lines.push(`${dir}: Blackfish domain present`)
      continue
    }
    ok = false
    lines.push(
      found.readers.length === 0
        ? `${dir}: Blackfish domain missing (no bundle reads the build's domain)`
        : `${dir}: Blackfish domain missing from ${found.missing.length} of ${found.readers.length} bundles that read it`
    )
  }
  return { ok, lines }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const dirs = process.argv.slice(2)
  if (dirs.length === 0) {
    console.error('Usage: cloud-domain-built.mjs <built dir>...')
    process.exit(2)
  }
  const { ok, lines } = checkCloudDomainBuilt(dirs)
  for (const line of lines) {
    console.log(`[cloud-domain] ${line}`)
  }
  if (!ok) {
    console.error(
      '[cloud-domain] BLACKFISH_CLOUD_DOMAIN is set but the build did not carry it: the variable was lost before the build define'
    )
    process.exit(1)
  }
}
