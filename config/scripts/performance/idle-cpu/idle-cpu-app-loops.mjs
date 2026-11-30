// Mounts the app's own always-on loop markup (an svg `animate-spin` loader, an `animate-pulse` dot
// and the worker chip's dot grid), styled only by the app's CSS, so a run measures what those
// classes cost while they stay in view, not a synthetic keyframe.
export async function installAppLoops(page, count) {
  if (count <= 0) {
    return
  }
  await page.evaluate((loopCount) => {
    document.querySelector('[data-orca-idle-bench-app-loops]')?.remove()
    const host = document.createElement('div')
    host.setAttribute('data-orca-idle-bench-app-loops', String(loopCount))
    host.style.cssText =
      'position:fixed;bottom:16px;right:16px;z-index:2147483647;display:flex;flex-wrap:wrap;gap:6px;max-width:240px;pointer-events:none'
    const svgNs = 'http://www.w3.org/2000/svg'
    for (let index = 0; index < loopCount; index += 1) {
      const spinner = document.createElementNS(svgNs, 'svg')
      spinner.setAttribute('viewBox', '0 0 24 24')
      spinner.setAttribute('fill', 'none')
      spinner.setAttribute('stroke', 'currentColor')
      spinner.setAttribute('stroke-width', '2')
      spinner.setAttribute('class', 'lucide size-3 animate-spin text-muted-foreground')
      const arc = document.createElementNS(svgNs, 'path')
      arc.setAttribute('d', 'M21 12a9 9 0 1 1-6.219-8.56')
      spinner.appendChild(arc)
      host.appendChild(spinner)

      const pulse = document.createElement('span')
      pulse.className = 'block size-1.5 animate-pulse rounded-full bg-foreground'
      host.appendChild(pulse)

      const grid = document.createElement('span')
      grid.className = 'worker-dock-dot-grid grid grid-cols-[repeat(3,2px)] gap-px'
      for (let cell = 0; cell < 9; cell += 1) {
        const dot = document.createElement('span')
        dot.className = 'block size-0.5 rounded-[1px] bg-agent-working'
        dot.style.animationDelay = `${((2000 * (Math.floor(cell / 3) + (cell % 3))) / 7.5).toFixed(1)}ms`
        grid.appendChild(dot)
      }
      host.appendChild(grid)
    }
    document.body.appendChild(host)
  }, count)
}
