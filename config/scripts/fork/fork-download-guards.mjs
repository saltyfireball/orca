// BAD-1736: fork-sync's orcad-template-fork job downloads the Windows security and registry addons
// only `if: hashFiles(...)` finds upstream's build script for them, as upstream's own assembly
// does. Should upstream move or rename that script, the step would be skipped with no word and the
// lane would fail later, at the template build, or pack without the addon. This fails the lane
// first, naming the step and each path its guard looks for.
//
//   node config/scripts/fork/fork-download-guards.mjs [JOB]   exits 1 naming each dead guard
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parse } from 'yaml'

export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
export const WORKFLOW = '.github/workflows/fork-sync.yml'
export const DEFAULT_JOB = 'orcad-template-fork'

const HASH_FILES = /hashFiles\(([^)]*)\)/g
const QUOTED = /'([^']+)'|"([^"]+)"/g

/** The paths each hashFiles(...) in an `if:` names. */
export function hashFilesPaths(condition) {
  const paths = []
  for (const [, args] of String(condition).matchAll(HASH_FILES)) {
    for (const match of args.matchAll(QUOTED)) {
      paths.push(match[1] ?? match[2])
    }
  }
  return paths
}

/** The job's download-artifact steps whose `if:` is a hashFiles guard, as `{ step, paths }`. */
export function downloadGuards(workflowText, job = DEFAULT_JOB) {
  const steps = parse(workflowText)?.jobs?.[job]?.steps
  if (!Array.isArray(steps)) {
    throw new Error(`${WORKFLOW} has no ${job} job with steps`)
  }
  return steps
    .filter((step) => String(step.uses ?? '').startsWith('actions/download-artifact@'))
    .map((step) => ({
      step: step.name ?? step.with?.name ?? 'download-artifact',
      paths: hashFilesPaths(step.if ?? '')
    }))
    .filter(({ paths }) => paths.length > 0)
}

/** Guards none of whose paths exist: hashFiles would be empty and the step skipped. */
export function deadGuards(guards, exists) {
  return guards.filter(({ paths }) => !paths.some(exists))
}

export function main(job = DEFAULT_JOB, root = REPO_ROOT) {
  const guards = downloadGuards(readFileSync(path.join(root, WORKFLOW), 'utf8'), job)
  const dead = deadGuards(guards, (file) => existsSync(path.join(root, file)))
  for (const { step, paths } of dead) {
    process.stderr.write(
      `::error::${job}: "${step}" would be skipped: none of ${paths.join(', ')} exists. Upstream moved the build script it depends on; point the step's hashFiles at the new path.\n`
    )
  }
  if (dead.length > 0) {
    return 1
  }
  process.stdout.write(
    `fork download guards: ${guards.length} guarded download steps in ${job} find their build script\n`
  )
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv[2])
}
