#!/usr/bin/env node
// Typing latency in the native chat composer with a busy sidebar (many worktrees, working agents).
// Launches the e2e build (`node config/scripts/desktop-build/execution/run-electron-vite-build.mjs --mode e2e`
// with VITE_EXPOSE_STORE=true) in an isolated profile, types into the composer and reports per-key
// event timing, long tasks and the worst key-to-paint gap. Writes nothing to the user's real profile.
//
// Usage: node tests/tools/benchmarks/native-chat-typing-latency.mjs [--worktrees 30] [--agents 3]
//   [--keys 300] [--churn-ms 200] [--trace out.json] [--cpuprofile out.cpuprofile] [--max-ms 100]
import { _electron as electron } from '@stablyai/playwright-test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function parseArgs(argv) {
  const o = {
    worktrees: 30,
    agents: 3,
    keys: 300,
    churnMs: 200,
    trace: null,
    cpuprofile: null,
    maxMs: 0
  }
  for (let i = 0; i < argv.length; i += 1) {
    const v = () => argv[++i]
    if (argv[i] === '--worktrees') {
      o.worktrees = Number(v())
    } else if (argv[i] === '--agents') {
      o.agents = Number(v())
    } else if (argv[i] === '--keys') {
      o.keys = Number(v())
    } else if (argv[i] === '--churn-ms') {
      o.churnMs = Number(v())
    } else if (argv[i] === '--trace') {
      o.trace = v()
    } else if (argv[i] === '--cpuprofile') {
      o.cpuprofile = v()
    } else if (argv[i] === '--max-ms') {
      o.maxMs = Number(v())
    }
  }
  return o
}

const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: 'pipe' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function createRepo(count) {
  const repoDir = mkdtempSync(path.join(os.tmpdir(), 'orca-typing-repo-'))
  const dirs = [repoDir]
  run('git', ['init', '-b', 'main'], repoDir)
  run('git', ['config', 'user.email', 'typing@test.local'], repoDir)
  run('git', ['config', 'user.name', 'Typing Benchmark'], repoDir)
  writeFileSync(path.join(repoDir, 'README.md'), '# typing benchmark\n')
  run('git', ['add', '-A'], repoDir)
  run('git', ['commit', '-m', 'init'], repoDir)
  for (let i = 2; i <= count; i += 1) {
    const dir = path.join(path.dirname(repoDir), `orca-typing-wt-${i}-${Date.now()}`)
    dirs.push(dir)
    run('git', ['worktree', 'add', dir, '-b', `typing-${i}`], repoDir)
  }
  return { repoDir, dirs }
}

async function main() {
  const o = parseArgs(process.argv.slice(2))
  const root = path.resolve(import.meta.dirname, '../../..')
  const mainPath = path.join(root, 'out', 'main', 'index.js')
  const userData = mkdtempSync(path.join(os.tmpdir(), 'orca-typing-userdata-'))
  const home = path.join(userData, 'home')
  mkdirSync(home, { recursive: true })
  writeFileSync(
    path.join(userData, 'orca-data.json'),
    JSON.stringify({
      settings: {
        telemetry: {
          optedIn: true,
          installId: '00000000-0000-4000-8000-000000000000',
          existedBeforeTelemetryRelease: false
        }
      },
      onboarding: {
        flowVersion: 2,
        closedAt: 1,
        outcome: 'completed',
        lastCompletedStep: 3
      },
      ui: {
        contextualToursSeenIds: [
          'workspace-board',
          'browser',
          'tasks',
          'automations',
          'workspace-creation'
        ],
        contextualToursAutoEligible: false,
        projectOrderManualDefaultNoticeDismissed: true
      }
    })
  )
  const { repoDir, dirs } = createRepo(o.worktrees)
  const cleanEnv = { ...process.env }
  for (const name of ['ELECTRON_RUN_AS_NODE', 'CODEX_HOME', 'ORCA_CODEX_HOME']) {
    delete cleanEnv[name]
  }
  const app = await electron.launch({
    args: [mainPath],
    env: {
      ...cleanEnv,
      NODE_ENV: 'development',
      ORCA_BACKGROUND_LAUNCH: '1',
      ORCA_E2E_USER_DATA_DIR: userData,
      HOME: home,
      USERPROFILE: home,
      ORCA_E2E_HOME_DIR: home,
      ORCA_E2E_HEADLESS: '1'
    }
  })
  let exitCode = 0
  try {
    const page = await app.firstWindow({ timeout: 120_000 })
    await page.waitForFunction(
      () => window.__store?.getState().workspaceSessionReady === true,
      null,
      { timeout: 90_000 }
    )
    await page.evaluate(async (repoPath) => {
      const added = await window.api.repos.add({ path: repoPath })
      const store = window.__store
      await store.getState().fetchRepos({ runtimeEnvironmentId: null })
      const repo = store.getState().repos.find((r) => r.id === added.repo.id)
      await store.getState().fetchWorktrees(repo.id, { requireAuthoritative: true })
      const paths = (store.getState().detectedWorktreesByRepo[repo.id]?.worktrees ?? [])
        .filter((w) => !w.selectedCheckout)
        .map((w) => w.path)
      await store.getState().updateRepo(repo.id, {
        externalWorktreeVisibility: 'show',
        importedExternalWorktreePaths: paths,
        externalWorktreeInboxBaselinePaths: paths
      })
      await store.getState().fetchWorktrees(repo.id, { requireAuthoritative: true })
    }, repoDir)
    await page.waitForFunction(
      (n) => Object.values(window.__store.getState().worktreesByRepo).flat().length === n,
      o.worktrees,
      { timeout: 120_000 }
    )
    // Busy sidebar: working agents in every worktree, then show the first pane as a native chat.
    const seeded = await page.evaluate(
      async ({ agents }) => {
        await window.api.settings.set({
          nativeChatProviders: { claude: true, codex: true }
        })
        const store = window.__store
        store.setState({ settings: await window.api.settings.get() })
        const s = store.getState()
        s.setSidebarOpen(true)
        const worktrees = Object.values(s.worktreesByRepo).flat()
        const first = worktrees[0]
        s.setActiveWorktree(first.id)
        return { first: first.id, count: worktrees.length, agents }
      },
      { agents: o.agents }
    )
    console.log('[typing] seeded', JSON.stringify(seeded))
    await page.waitForFunction(
      () => {
        const st = window.__store.getState()
        const id = st.activeWorktreeId
        return id && (st.tabsByWorktree[id] ?? []).length > 0
      },
      null,
      { timeout: 60_000 }
    )
    await page.evaluate(
      ({ agents }) => {
        const store = window.__store
        const st = store.getState()
        const now = Date.now()
        Object.values(st.worktreesByRepo)
          .flat()
          .forEach((w, wi) => {
            const cur = store.getState()
            const tab =
              cur.tabsByWorktree[w.id]?.[0] ??
              cur.createTab(w.id, undefined, undefined, {
                activate: false,
                id: `typing-tab-${wi}`
              })
            for (let a = 0; a < agents; a += 1) {
              const type = a % 2 === 0 ? 'codex' : 'claude'
              const leaf = `00000000-0000-4000-8000-${(BigInt(wi) * 10n + BigInt(a + 1)).toString(16).padStart(12, '0')}`
              store.getState().setAgentStatus(
                `${tab.id}:${leaf}`,
                {
                  state: 'working',
                  prompt: `agent ${wi}.${a}`,
                  agentType: type
                },
                type,
                { updatedAt: now, stateStartedAt: now },
                { tabId: tab.id, worktreeId: w.id }
              )
            }
          })
      },
      { agents: o.agents }
    )
    // Wait for the active worktree's terminal pane, then show it as a native chat.
    await page.waitForFunction(
      () => {
        const st = window.__store.getState()
        const wt = st.activeWorktreeId
        const tab = (st.tabsByWorktree[wt] ?? [])[0]
        const manager = tab && window.__paneManagers?.get(tab.id)
        return Boolean(manager?.getActivePane?.()?.leafId)
      },
      null,
      { timeout: 60_000 }
    )
    const toggled = await page.evaluate(() => {
      const st = window.__store.getState()
      const wt = st.activeWorktreeId
      const row = (st.tabsByWorktree[wt] ?? [])[0]
      const leafId = window.__paneManagers.get(row.id).getActivePane().leafId
      const unified = (st.unifiedTabsByWorktree[wt] ?? []).find(
        (t) => t.contentType === 'terminal' && t.entityId === row.id
      )
      st.setAgentStatus(
        `${row.id}:${leafId}`,
        { state: 'done', agentType: 'claude', prompt: '' },
        'Claude',
        undefined,
        { worktreeId: wt }
      )
      st.toggleTabViewMode(unified.id)
      return { tab: unified.id }
    })
    console.log('[typing] toggled', JSON.stringify(toggled))
    await page
      .waitForFunction(
        () => {
          const st = window.__store.getState()
          return (st.unifiedTabsByWorktree[st.activeWorktreeId] ?? []).some(
            (t) => t.viewMode === 'chat'
          )
        },
        null,
        { timeout: 30_000 }
      )
      .catch(() => console.log('[typing] viewMode never became chat'))
    const editor = page
      .locator('[data-native-chat-composer-scope] [contenteditable="true"]')
      .first()
    await editor.waitFor({ state: 'visible', timeout: 60_000 }).catch(async (error) => {
      console.log('[typing] composer not found', String(error).slice(0, 200))
      console.log(
        JSON.stringify(
          await page.evaluate(() => {
            const st = window.__store.getState()
            const wt = st.activeWorktreeId
            return {
              tabs: (st.unifiedTabsByWorktree[wt] ?? []).map((t) => ({
                id: t.id,
                type: t.contentType,
                vm: t.viewMode
              })),
              ce: document.querySelectorAll('[contenteditable]').length,
              scope: document.querySelectorAll('[data-native-chat-composer-scope]').length,
              chat: document.querySelectorAll('[class*=native-chat]').length
            }
          })
        )
      )
      throw error
    })
    await editor.click()

    await page.evaluate(
      ({ churnMs }) => {
        window.__typing = { long: [], events: [], keys: [], frameGaps: [] }
        new PerformanceObserver((l) => {
          for (const e of l.getEntries()) {
            window.__typing.long.push({ at: e.startTime, d: e.duration })
          }
        }).observe({ type: 'longtask', buffered: true })
        try {
          new PerformanceObserver((l) => {
            for (const e of l.getEntries()) {
              if (
                e.name === 'keydown' ||
                e.name === 'keypress' ||
                e.name === 'input' ||
                e.name === 'beforeinput'
              ) {
                window.__typing.events.push({
                  n: e.name,
                  delay: e.processingStart - e.startTime,
                  proc: e.processingEnd - e.processingStart,
                  d: e.duration
                })
              }
            }
          }).observe({ type: 'event', durationThreshold: 16, buffered: true })
        } catch {}
        let last = performance.now()
        const tick = () => {
          const n = performance.now()
          window.__typing.frameGaps.push(n - last)
          last = n
          requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
        document.addEventListener(
          'keydown',
          () => {
            const t0 = performance.now()
            requestAnimationFrame(() =>
              setTimeout(() => window.__typing.keys.push(performance.now() - t0), 0)
            )
          },
          true
        )
        if (churnMs > 0) {
          // Agent status churn: rewrite working agent rows as hooks and polling do.
          setInterval(() => {
            const st = window.__store.getState()
            const keys = [...(st.agentStatusByPaneKey?.keys?.() ?? [])]
            const k = keys[Math.floor(Math.random() * keys.length)]
            const row = k && st.agentStatusByPaneKey.get(k)
            if (row) {
              const now = Date.now()
              st.setAgentStatus(
                k,
                { ...row, prompt: `${row.prompt ?? ''}` },
                row.agentType,
                { updatedAt: now, stateStartedAt: row.stateStartedAt ?? now },
                { tabId: k.split(':')[0], worktreeId: row.worktreeId }
              )
            }
          }, churnMs)
        }
      },
      { churnMs: o.churnMs }
    )

    const cdp = await app
      .context()
      .newCDPSession(page)
      .catch(() => null)
    if (cdp && o.cpuprofile) {
      await cdp.send('Profiler.enable')
      await cdp.send('Profiler.start')
    }
    if (o.trace) {
      await app.evaluate(async ({ contentTracing }) => {
        await contentTracing.startRecording({
          included_categories: [
            'devtools.timeline',
            'v8.execute',
            'toplevel',
            'disabled-by-default-devtools.timeline'
          ]
        })
      })
    }
    const text = 'the quick brown fox jumps over the lazy dog '
    for (let i = 0; i < o.keys; i += 1) {
      await page.keyboard.type(text[i % text.length], { delay: 0 })
      await sleep(25)
    }
    await sleep(500)
    if (cdp && o.cpuprofile) {
      const { profile } = await cdp.send('Profiler.stop')
      writeFileSync(o.cpuprofile, JSON.stringify(profile))
    }
    if (o.trace) {
      await app.evaluate(async ({ contentTracing }, out) => {
        await contentTracing.stopRecording(out)
      }, path.resolve(o.trace))
    }
    const res = await page.evaluate(() => window.__typing)
    const pct = (a, p) => {
      const s = [...a].sort((x, y) => x - y)
      return s.length
        ? Math.round(s[Math.min(s.length - 1, Math.ceil(s.length * p) - 1)] * 10) / 10
        : null
    }
    const summary = {
      keys: res.keys.length,
      keyToPaintMs: {
        p50: pct(res.keys, 0.5),
        p95: pct(res.keys, 0.95),
        p99: pct(res.keys, 0.99),
        max: pct(res.keys, 1)
      },
      longTasks: res.long.length,
      longTaskTopMs: res.long
        .map((x) => Math.round(x.d))
        .sort((a, b) => b - a)
        .slice(0, 8),
      slowEvents: res.events.sort((a, b) => b.d - a.d).slice(0, 5),
      frameGapMaxMs: pct(res.frameGaps, 1)
    }
    console.log('[typing] result', JSON.stringify(summary, null, 2))
    if (o.maxMs > 0 && (summary.keyToPaintMs.max ?? 0) > o.maxMs) {
      console.error(
        `[typing] FAIL: worst key-to-paint ${summary.keyToPaintMs.max} ms > ${o.maxMs} ms`
      )
      exitCode = 1
    }
  } finally {
    await app.close().catch(() => {})
    for (const d of [...dirs, userData]) {
      rmSync(d, { recursive: true, force: true })
    }
  }
  process.exit(exitCode)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
