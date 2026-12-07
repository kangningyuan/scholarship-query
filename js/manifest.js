/**
 * manifest 获取与竞速
 *
 * 主路径：按波次向所有域名发起 manifest 请求，第一个通过结构校验的获胜。
 * 兜底：jsDelivr Data API 动态列目录（无需分片数量常量）。
 * 最后：本地缓存 manifest。
 */

import { MANIFEST_TTL, DISCOVERY } from './config.js'
import { bootstrapHosts, buildManifestUrl, noteSuccess, noteFailure } from './hosts.js'
import { readJSON, writeJSON, remove } from './storage.js'

const CURRENT_KEY = 'sch_manifest_v3'
const PREV_KEY = 'sch_prev_manifest_v3'
const VERSION_PATTERN = /^[A-Za-z0-9._-]+$/
const CHUNK_PATTERN = /^chunk_\d{3}\.json$/

export function validateManifest(raw, allowWeak) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('manifest 不是对象')
  }
  if (raw.schema !== 1) throw new Error(`manifest schema 不支持: ${raw.schema}`)
  if (typeof raw.version !== 'string' || !VERSION_PATTERN.test(raw.version)) {
    throw new Error('manifest.version 非法')
  }
  if (!Array.isArray(raw.chunks) || !raw.chunks.length) {
    throw new Error('manifest.chunks 为空')
  }

  const names = new Set()
  let recordSum = 0

  for (const chunk of raw.chunks) {
    if (!chunk || typeof chunk !== 'object') throw new Error('manifest.chunks 项非法')
    if (typeof chunk.name !== 'string' || !CHUNK_PATTERN.test(chunk.name)) {
      throw new Error(`分片名称非法: ${chunk.name}`)
    }
    if (names.has(chunk.name)) throw new Error(`分片重复: ${chunk.name}`)
    names.add(chunk.name)

    if (!Number.isInteger(chunk.size) || chunk.size <= 0) {
      throw new Error(`${chunk.name} size 非法`)
    }

    if (chunk.records == null) {
      if (!allowWeak) throw new Error(`${chunk.name} 缺少 records`)
    } else {
      if (!Number.isInteger(chunk.records) || chunk.records < 0) {
        throw new Error(`${chunk.name} records 非法`)
      }
      recordSum += chunk.records
    }

    if (chunk.sha256 == null || chunk.sha256 === '') {
      if (!allowWeak) throw new Error(`${chunk.name} 缺少 sha256`)
    } else if (typeof chunk.sha256 !== 'string') {
      throw new Error(`${chunk.name} sha256 非法`)
    }
  }

  if (!allowWeak) {
    if (!Number.isInteger(raw.totalRecords) || raw.totalRecords !== recordSum) {
      throw new Error('manifest.totalRecords 与分片记录数之和不一致')
    }
  }

  return raw
}

export function getCachedManifest() {
  return readJSON(CURRENT_KEY, null)
}

export function getPreviousManifest() {
  const row = readJSON(PREV_KEY, null)
  return row && row.manifest ? row.manifest : null
}

export function saveManifest(manifest, hostId) {
  const current = getCachedManifest()
  if (current && current.manifest && current.manifest.version !== manifest.version) {
    writeJSON(PREV_KEY, current)
  }
  writeJSON(CURRENT_KEY, { manifest, hostId, savedAt: Date.now() })
}

export function clearManifestCache() {
  remove(CURRENT_KEY)
  remove(PREV_KEY)
}

function fetchManifestFromHost(host, timeout) {
  const controller = new AbortController()
  const started = Date.now()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeout || 6000)

  const promise = (async () => {
    try {
      const response = await fetch(buildManifestUrl(host), {
        signal: controller.signal,
        cache: 'no-store'
      })
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`)
        error.status = response.status
        throw error
      }

      const text = await response.text()
      let raw
      try {
        raw = JSON.parse(text)
      } catch (error) {
        throw new Error('manifest 不是合法 JSON')
      }

      validateManifest(raw, false)
      noteSuccess(host.id, Date.now() - started)
      return { manifest: raw, hostId: host.id }
    } catch (error) {
      if (controller.signal.aborted) {
        error.aborted = true
        error.timeout = timedOut
      }
      if (!error.aborted && error.status !== 404) noteFailure(host.id)
      throw error
    } finally {
      clearTimeout(timer)
    }
  })()

  return {
    promise,
    hostId: host.id,
    abort: () => controller.abort()
  }
}

const SETTLE_MS = 2500
// 拿到第一个真实 tag 后，再等一小段时间收集其它域名，
// 选择 generatedAt 最新的版本，避免旧边缘缓存“抢答”成旧数据。
const TAG_SETTLE_MS = 1000

function isWeakVersion(version) {
  return !version || version === 'main' || version.indexOf('main-') === 0
}

/**
 * 波次竞速：wave 0 立即发，wave 1/2 延迟启动。
 * 真实 tag 到达后再等 tagSettleMs，收集其它域名并选择 generatedAt 最新的版本；
 * 如果先拿到的是 seed/main manifest，则等更长时间，避免被旧缓存“抢答”。
 */
export function raceManifest(options = {}) {
  // 默认只让 bootstrap 域名竞速；扩展域名留给分片兜底。
  const hosts = (options.hosts || bootstrapHosts()).filter((host) => host.enabled !== false)
  const waveDelay = options.waveDelay == null ? 300 : options.waveDelay
  const tagSettleMs = options.tagSettleMs == null ? TAG_SETTLE_MS : options.tagSettleMs
  const timeout = options.timeout || 6000

  return new Promise((resolve, reject) => {
    if (!hosts.length) {
      reject(new Error('没有可用域名'))
      return
    }

    const waves = []
    hosts.forEach((host) => {
      const index = host.wave || 0
      if (!waves[index]) waves[index] = []
      waves[index].push(host)
    })
    const groups = waves.filter((group) => group && group.length)

    const tasks = []
    const timers = []
    const errors = []
    let started = 0
    let failed = 0
    let allStarted = false
    let settled = false
    let best = null
    let settleTimer = null
    let realSettleStarted = false

    function cleanup() {
      timers.forEach((timer) => clearTimeout(timer))
      if (settleTimer) clearTimeout(settleTimer)
    }

    function finish(value) {
      if (settled) return
      settled = true
      cleanup()
      tasks.forEach((task) => task.abort && task.abort())
      resolve(value)
    }

    function freshness(value) {
      const manifest = value && value.manifest
      if (!manifest || isWeakVersion(manifest.version)) return -1
      const parsed = Date.parse(manifest.generatedAt || '')
      return Number.isNaN(parsed) ? 0 : parsed
    }

    function prefer(a, b) {
      if (!a) return b
      if (!b) return a
      const fa = freshness(a)
      const fb = freshness(b)
      if (fa !== fb) return fa > fb ? a : b
      return String(a.manifest.version) >= String(b.manifest.version) ? a : b
    }

    function accept(value) {
      if (settled) return
      best = prefer(best, value)

      const version = value.manifest && value.manifest.version
      if (!isWeakVersion(version)) {
        // 真实 tag：不要立刻采用，给其它域名一个短窗口，
        // 选 generatedAt 最新的版本，避免旧边缘缓存抢答。
        if (!realSettleStarted) {
          realSettleStarted = true
          if (settleTimer) {
            clearTimeout(settleTimer)
            settleTimer = null
          }
          settleTimer = setTimeout(() => finish(best), tagSettleMs)
        }
        return
      }

      // 先拿到的是 seed/main：给其他域名一个较长窗口等真实 tag
      if (!settleTimer) {
        settleTimer = setTimeout(() => finish(best), SETTLE_MS)
      }
    }

    function fail(error) {
      errors.push(error)
      failed += 1
      if (settled) return
      if (allStarted && failed >= started) {
        if (best) {
          finish(best)
          return
        }
        settled = true
        cleanup()
        tasks.forEach((task) => task.abort && task.abort())
        reject(new Error(errors.map((item) => item.message).join('; ')))
      }
    }

    function startGroup(group, isLast) {
      if (settled) return
      if (isLast) allStarted = true
      group.forEach((host) => {
        started += 1
        const task = fetchManifestFromHost(host, timeout)
        tasks.push(task)
        task.promise.then(accept, fail)
      })
    }

    groups.forEach((group, index) => {
      const isLast = index === groups.length - 1
      if (index === 0) {
        startGroup(group, isLast)
      } else {
        timers.push(setTimeout(() => startGroup(group, isLast), index * waveDelay))
      }
    })
  })
}

/**
 * 兜底：用 jsDelivr Data API 动态列出 data_v2/ 下的分片。
 * API 返回的 hash 是 base64 编码的 SHA-256（已实测）。
 */
export async function discoverViaJsDelivrApi(timeout) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout || 6000)
  try {
    const response = await fetch(DISCOVERY.jsdelivrApi, {
      signal: controller.signal,
      cache: 'no-store'
    })
    if (!response.ok) throw new Error(`jsDelivr API HTTP ${response.status}`)

    const data = await response.json()
    const files = (data.files || [])
      .filter((file) => /^\/data_v2\/chunk_\d{3}\.json$/.test(file.name))
      .sort((a, b) => a.name.localeCompare(b.name))

    if (!files.length) throw new Error('jsDelivr API 未找到 data_v2 分片')

    const manifest = {
      schema: 1,
      version: 'main',
      sourceCommit: '',
      generatedAt: '',
      totalRecords: null,
      chunks: files.map((file) => ({
        name: file.name.split('/').pop(),
        size: file.size,
        records: null,
        sha256: file.hash
      }))
    }

    validateManifest(manifest, true)
    return { manifest, hostId: 'jsdelivr-api' }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 正常加载 manifest；失败时依次尝试 API 发现、本地缓存。
 */
export async function loadManifest(options = {}) {
  const hosts = options.hosts || bootstrapHosts()
  const cached = getCachedManifest()

  if (!options.forceRefresh && cached && Date.now() - (cached.savedAt || 0) < MANIFEST_TTL) {
    return { manifest: cached.manifest, hostId: cached.hostId, fromCache: true }
  }

  try {
    const result = await raceManifest({
      hosts,
      waveDelay: options.waveDelay,
      timeout: options.timeout
    })
    saveManifest(result.manifest, result.hostId)
    return { manifest: result.manifest, hostId: result.hostId, fromCache: false }
  } catch (raceError) {
    // 有本地 manifest 时优先保证可用：离线/弱网下不要先做耗时探测
    if (cached && cached.manifest) {
      return {
        manifest: cached.manifest,
        hostId: cached.hostId,
        fromCache: true,
        error: raceError
      }
    }

    try {
      const discovered = await discoverViaJsDelivrApi(options.timeout)
      saveManifest(discovered.manifest, discovered.hostId)
      return {
        manifest: discovered.manifest,
        hostId: discovered.hostId,
        fromCache: false,
        discovered: true
      }
    } catch (discoveryError) {
      throw raceError
    }
  }
}
