// Wall-clock stamps for the dev build lane (BAD-992): the lane's log carries no times of its own, so
// every line and phase the lane and dev-build write is stamped, and each phase reports its length.

/** `HH:MM:SS` in the machine's local time. */
export function clockStamp(date) {
  const two = (value) => String(value).padStart(2, '0')
  return `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`
}

export function formatDuration(ms) {
  const seconds = Math.round(ms / 1000)
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`
}

/**
 * Phases run one at a time: starting one ends the previous. `write` receives each stamped line.
 * `summary()` lists every finished phase with its length, for the end of a pass.
 */
export function createPhaseTimer({ prefix, now = () => Date.now(), write = console.log }) {
  const finished = []
  let current = null
  const stamp = (line) => `${prefix} ${clockStamp(new Date(now()))} ${line}`
  const end = () => {
    if (!current) {
      return
    }
    const ms = now() - current.startedAt
    finished.push({ name: current.name, ms })
    write(stamp(`phase ${current.name} took ${formatDuration(ms)}`))
    current = null
  }
  return {
    log: (line) => write(stamp(line)),
    start: (name) => {
      end()
      current = { name, startedAt: now() }
      write(stamp(`phase ${name} started`))
    },
    end,
    summary: () => {
      end()
      return finished.map((phase) => `${phase.name} ${formatDuration(phase.ms)}`).join(', ')
    }
  }
}
