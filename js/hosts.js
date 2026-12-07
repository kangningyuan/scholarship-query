/**
 * 域名池与 URL 构造
 *
 * 关键点：
 *   - 域名列表来自源码常量，不依赖任何网络配置；
 *   - manifest 用分支（@main）读取，分片用不可变 tag 读取；
 *   - 健康度/延迟只影响顺序，不影响正确性。
 */

import { HOSTS, DATA_DIR, MANIFEST_PATH } from './config.js'
import { readJSON, writeJSON } from './storage.js'

const HEALTH_KEY = 'sch_host_health_v3'
const BLOCK_MS = 10 * 60 * 1000
const MAX_INFLIGHT_PER_HOST = 2

const inFlight = new Map()

export function enabledHosts() {
  return HOSTS.filter((host) => host.enabled)
}

/**
 * 参与 manifest 竞速的域名；其余域名只作为分片兜底。
 */
export function bootstrapHosts() {
  return enabledHosts().filter((host) => host.bootstrap !== false)
}

// origin 用相对路径，兼容 GitHub Pages 的 /repo/ 子路径部署
function originPrefix(host) {
  return host.base ? host.base + '/' : './'
}

export function buildManifestUrl(host) {
  const stamp = Date.now()
  if (host.type === 'origin') return `${originPrefix(host)}${MANIFEST_PATH}?t=${stamp}`
  if (host.type === 'jsdelivr') return `${host.base}@main/${MANIFEST_PATH}?t=${stamp}`
  return `${host.base}/main/${MANIFEST_PATH}?t=${stamp}`
}

export function buildChunkUrl(host, version, name) {
  const path = `${DATA_DIR}/${name}`
  if (host.type === 'origin') {
    return `${originPrefix(host)}${path}?v=${encodeURIComponent(version)}`
  }
  if (host.type === 'jsdelivr') return `${host.base}@${version}/${path}`
  return `${host.base}/${version}/${path}`
}

/**
 * 最后兜底探测用的 URL（不依赖 manifest）。
 * dir 为 data_v2 或 data（legacy）。
 */
export function buildProbeUrl(host, dir, name) {
  const stamp = Date.now()
  if (host.type === 'origin') return `${host.base}/${dir}/${name}?t=${stamp}`
  if (host.type === 'jsdelivr') return `${host.base}@main/${dir}/${name}?t=${stamp}`
  return `${host.base}/main/${dir}/${name}?t=${stamp}`
}

function readHealth() {
  return readJSON(HEALTH_KEY, {})
}

function writeHealth(health) {
  writeJSON(HEALTH_KEY, health)
}

function ensureEntry(health, id) {
  if (!health[id]) {
    health[id] = { ok: 0, fail: 0, streak: 0, ewmaMs: 0, lastFailAt: 0, blockedUntil: 0 }
  }
  return health[id]
}

export function noteSuccess(hostId, ms) {
  const health = readHealth()
  const entry = ensureEntry(health, hostId)
  entry.ok += 1
  entry.streak = 0
  entry.blockedUntil = 0
  entry.ewmaMs = entry.ewmaMs ? entry.ewmaMs * 0.7 + ms * 0.3 : ms
  writeHealth(health)
}

export function noteFailure(hostId) {
  const health = readHealth()
  const entry = ensureEntry(health, hostId)
  entry.fail += 1
  entry.streak += 1
  entry.lastFailAt = Date.now()
  if (entry.streak >= 3) entry.blockedUntil = Date.now() + BLOCK_MS
  writeHealth(health)
}

export function resetHealth() {
  writeJSON(HEALTH_KEY, {})
}

function successRate(entry) {
  const total = entry.ok + entry.fail
  return total ? (entry.ok + 1) / (total + 2) : 0.5
}

function rankHost(host) {
  const health = readHealth()
  const entry = health[host.id] || { ok: 0, fail: 0, streak: 0, ewmaMs: 0, blockedUntil: 0 }
  return {
    host,
    blocked: entry.blockedUntil > Date.now(),
    streak: entry.streak,
    rate: successRate(entry),
    ewmaMs: entry.ewmaMs || 999999,
    priority: host.priority
  }
}

/**
 * 返回按"当前可用性"排序的域名；不修改原始数组。
 */
export function orderHosts(hosts) {
  return (hosts || enabledHosts())
    .map(rankHost)
    .sort((a, b) => {
      if (a.blocked !== b.blocked) return a.blocked ? 1 : -1
      if (a.streak !== b.streak) return a.streak - b.streak
      if (a.rate !== b.rate) return b.rate - a.rate
      if (a.ewmaMs !== b.ewmaMs) return a.ewmaMs - b.ewmaMs
      return a.priority - b.priority
    })
    .map((item) => item.host)
}

export function beginHost(hostId) {
  inFlight.set(hostId, (inFlight.get(hostId) || 0) + 1)
}

export function endHost(hostId) {
  const next = (inFlight.get(hostId) || 1) - 1
  if (next <= 0) inFlight.delete(hostId)
  else inFlight.set(hostId, next)
}

/**
 * 选一个域名：先排除本次已失败的，再优先选在途请求少的（把并发摊开）。
 */
export function pickHost(excludeIds, hosts) {
  const excluded = excludeIds instanceof Set ? excludeIds : new Set(excludeIds || [])
  const candidates = orderHosts(hosts).filter((host) => !excluded.has(host.id))
  if (!candidates.length) return null

  candidates.sort((a, b) => {
    const ai = inFlight.get(a.id) || 0
    const bi = inFlight.get(b.id) || 0
    if (ai !== bi) return ai - bi
    return 0
  })
  return candidates[0]
}

export function resetInFlight() {
  inFlight.clear()
}
