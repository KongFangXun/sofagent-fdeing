// cordis-plugin-sofagent-fdeing · src/index.ts（纯 JS 子集 · 零依赖 · 不订阅宿主事件）
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'

const PLUGIN_NAME = 'sofagent-fdeing'
const TIMEOUT_MS = 10_000
const MODES = ['init', 'check', 'next', 'watch', 'verify', 'export']

// 子进程 env 白名单最小集：仅基础运行时变量 + 本仓前缀变量（不透传 NODE_OPTIONS 等加载器注入变量与全量 process.env）。
const ENV_BASE = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ']
const ENV_PREFIXES = ['SOFAGENT_', 'FDEING_']

function buildEnv() {
  const env = {}
  for (const k of ENV_BASE) if (process.env[k] !== undefined) env[k] = process.env[k]
  for (const k of Object.keys(process.env)) {
    if (ENV_PREFIXES.some((p) => k.startsWith(p))) env[k] = process.env[k]
  }
  return env
}

// 仓根解析：src/ 与 dist/ 同深，各自上溯三级到仓根（plugin/<pkg>/<src|dist>/index.js）。
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

function runCli(mode, args) {
  return new Promise((resolve) => {
    const bin = join(repoRoot, 'tools', 'fdeing.mjs')
    let child
    try {
      child = execFile(process.execPath, [bin, mode, ...args], {
        cwd: repoRoot,
        timeout: TIMEOUT_MS,
        env: buildEnv(),
      })
    } catch (e) {
      const reason = String((e && e.message) || e)
      console.error(`[${PLUGIN_NAME}] 下游不可达：${reason}（未审）`)
      resolve({ ok: false, code: 'DOWNSTREAM_UNAVAILABLE', reason })
      return
    }
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    child.on('error', (e) => {
      const reason = String((e && e.message) || e)
      console.error(`[${PLUGIN_NAME}] 下游不可达：${reason}（未审）`)
      resolve({ ok: false, code: 'DOWNSTREAM_UNAVAILABLE', reason })
    })
    child.on('close', (code, signal) => {
      if (child.killed) {
        const reason = `下游子进程触发超时或被信号终止（退出码 ${code}，信号 ${signal || '无'}）：超时触发后下游可能捕获信号优雅退出，故退出码可为 0，仍不记成功（未审）`
        console.error(`[${PLUGIN_NAME}] 下游超时或终止：${reason}`)
        resolve({ ok: false, code: 'DOWNSTREAM_UNAVAILABLE', reason })
        return
      }
      if (code === 0) resolve({ ok: true, code: 'ok', result: out.trim() })
      else resolve({ ok: false, code: `EXIT_${code}`, reason: err.trim() || out.trim() })
    })
  })
}

export const pluginMeta = {
  id: PLUGIN_NAME,
  version: '1.0.0',
  description: 'fdeing 工具集转发（seam: non-seam:tool-set）——桥接 tools/fdeing.mjs 六种模式',
  seam: 'non-seam:tool-set',
}

export default {
  name: PLUGIN_NAME,
  apply(ctx) {
    const api = {
      modes: [...MODES],
      async invoke(mode, args = []) {
        if (!MODES.includes(mode)) {
          return { ok: false, code: 'BAD_MODE', reason: `仅支持：${MODES.join(' / ')}` }
        }
        try {
          return await runCli(mode, Array.isArray(args) ? args : [])
        } catch (e) {
          const reason = String((e && e.message) || e)
          console.error(`[${PLUGIN_NAME}] 调用异常：${reason}（未审）`)
          return { ok: false, code: 'DOWNSTREAM_ERROR', reason }
        }
      },
    }
    if (ctx && typeof ctx.provide === 'function') ctx.provide('sofagent.fdeing', api)
    else if (ctx) ctx.sofagent = { ...(ctx.sofagent || {}), fdeing: api }
    return undefined
  },
}
