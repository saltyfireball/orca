// BAD-1659: child of verify-built-modules-load.mjs. Requires each file named on stdin once, as
// the CLI's CommonJS output loads them, and prints one JSON line per file that throws while loading.
'use strict'
const files = require('node:fs').readFileSync(0, 'utf8').split('\n').filter(Boolean)
const failures = []
for (const file of files) {
  try {
    require(file)
  } catch (error) {
    const message = String(error?.message ?? error).split('\n')[0]
    failures.push({ file, name: error?.name ?? 'Error', message })
  }
}
process.stdout.write(`${JSON.stringify(failures)}\n`, () => process.exit(0))
