/**
 * 数据加载编排（Web 端）
 *
 * 能力：
 *   - manifest 竞速（最快且结构合法者胜）
 *   - 分片调度：按健康度/延迟选域名，慢请求触发对冲，winner 返回后 abort 另一个
 *   - 跨 CDN 合并：每片独立校验 records/size/sha256，来源可以不同
 *   - 缓存：IndexedDB 分片缓存；命中即秒开
 *   - 降级：任一分片失败时整体回退上一版本完整缓存
 */

import {
  CONCURRENCY,
  HEDGE_DELAY,
  MAX_ATTEMPTS,
  REQUEST_TIMEOUT,
  TOTAL_BUDGET
} from './config.js'
import {
  enabledHosts,
  buildChunkUrl,
  pickHost,
  beginHost,
  endHost,
  noteSuccess,
  noteFailure,
  resetHealth,
  resetInFlight
} from './hosts.js'
import { loadManifest, getPreviousManifest, clearManifestCache } from './manifest.js'
import { verifyChunk } from './integrity.js'
import { mapLimit } from './async.js'
import * as cache from './cache.js'

const inflight = new Map()

function startChunk(host, manifest, chunk) {
  const controller = new AbortController()
  const startedAt = Date.now()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, REQUEST_TIMEOUT)

  beginHost(host.id)

  const promise = (async () => {
    try {
      const url = buildChunkUrl(host, manifest.version, chunk.name)
      const response = await fetch(url, {
        signal: controller.signal,
        // 不可变 tag 可以放心走 HTTP 缓存；weak/main 版本必须绕开缓存
        cache: manifest.weak ? 'no-store' : 'default'
      })
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`)
        error.status = response.status
        throw error
      }

      const text = await response.text()
      let records
      try {
        records = JSON.parse(text)
      } catch (error) {
        throw new Error('响应不是合法 JSON（可能是 CDN 错误页）')
      }

      const check = await verifyChunk(records, text, chunk)
      if (!check.ok) {
        const error = new Error('完整性校验失败: ' + check.reason)
        error.integrity = true
        throw error
      }

      const ms = Date.now() - startedAt
      noteSuccess(host.id, ms)
      return { records, hostId: host.id, ms }
    } catch (error) {
      if (controller.signal.aborted) {
        error.aborted = true
        error.timeout = timedOut
      }
      // 404 多半是版本传播延迟，不惩罚域名；网络/5xx/完整性失败要降级
      if (!error.aborted && error.status !== 404) noteFailure(host.id)
      throw error
    } finally {
      clearTimeout(timer)
      endHost(host.id)
    }
  })()

  return {
    promise,
    hostId: host.id,
    abort: () => controller.abort()
  }
}

/**
 * 主请求 + 延迟对冲：谁先返回合法数据用谁，另一个立即 abort。
 */
function raceWithHedge(startPrimary, startHedge, hedgeDelay) {
  const tasks = []
  let settled = false
  let pending = 0
  let hedgeStarted = false
  let lastError = null
  let timer = null

  const promise = new Promise((resolve, reject) => {
    function finish(value) {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(value)
    }

    function fail(error) {
      if (settled) return
      lastError = error
      pending -= 1
      if (pending > 0) return

      if (!hedgeStarted && startHedge) {
        startHedgeNow()
        return
      }

      settled = true
      if (timer) clearTimeout(timer)
      reject(lastError)
    }

    function startHedgeNow() {
      if (settled || hedgeStarted) return
      hedgeStarted = true

      const task = startHedge ? startHedge() : null
      if (!task) {
        if (pending === 0) {
          settled = true
          if (timer) clearTimeout(timer)
          reject(lastError)
        }
        return
      }

      tasks.push(task)
      pending += 1
      task.promise.then(finish, fail)
    }

    const primary = startPrimary()
    tasks.push(primary)
    pending += 1
    primary.promise.then(finish, fail)
    timer = setTimeout(startHedgeNow, hedgeDelay)
  })

  return {
    promise,
    abort() {
      if (timer) clearTimeout(timer)
      tasks.forEach((task) => task && task.abort && task.abort())
    }
  }
}

async function fetchChunkWithHedge(chunk, manifest, hosts, deadline) {
  const key = `${manifest.version}|${chunk.name}`
  if (inflight.has(key)) return inflight.get(key)

  const promise = (async () => {
    const excluded = new Set()
    let lastError = null

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      if (Date.now() > deadline) throw new Error('整体加载超时')

      const first = pickHost(excluded, hosts)
      if (!first) break

      const second = pickHost(new Set([...excluded, first.id]), hosts)

      const race = raceWithHedge(
        () => startChunk(first, manifest, chunk),
        second ? () => startChunk(second, manifest, chunk) : null,
        HEDGE_DELAY
      )

      try {
        const result = await race.promise
        await cache.putChunk(manifest.version, chunk.name, result.records)
        return result
      } catch (error) {
        lastError = error
        excluded.add(first.id)
        if (second) excluded.add(second.id)
      } finally {
        race.abort()
      }
    }

    throw lastError || new Error('分片加载失败: ' + chunk.name)
  })()

  inflight.set(key, promise)
  try {
    return await promise
  } finally {
    inflight.delete(key)
  }
}

async function readCachedRecords(manifest) {
  // weak manifest（main 分支动态发现）没有可靠的版本身份，直接重新拉
  if (manifest.weak) return null

  const chunks = await Promise.all(
    manifest.chunks.map((chunk) => cache.getChunk(manifest.version, chunk.name))
  )
  if (!chunks.every((chunk) => Array.isArray(chunk))) return null
  return chunks.flat()
}

async function fetchAllChunks(manifest, hosts, onProgress, deadline) {
  const total = manifest.chunks.length
  let loaded = 0
  const sources = {}

  const entries = await mapLimit(manifest.chunks, CONCURRENCY, async (chunk) => {
    const result = await fetchChunkWithHedge(chunk, manifest, hosts, deadline)
    loaded += 1
    sources[chunk.name] = result.hostId
    if (typeof onProgress === 'function') {
      try {
        onProgress({ loaded, total })
      } catch (error) {
        // UI 回调异常不能影响加载
      }
    }
    return result
  })

  const records = []
  for (const entry of entries) {
    for (const record of entry.records) records.push(record)
  }

  if (manifest.totalRecords != null && records.length !== manifest.totalRecords) {
    throw new Error(`合并后记录数不符：期望 ${manifest.totalRecords}，实际 ${records.length}`)
  }

  return { records, sources }
}

/**
 * @param {{
 *   forceRefresh?: boolean,
 *   hosts?: Array,
 *   onProgress?: (p:{loaded:number,total:number})=>void,
 *   budget?: number
 * }} [options]
 */
export async function loadAll(options = {}) {
  // 分片可以使用完整域名池；manifest 竞速默认只用 bootstrap 域名。
  const hosts = options.hosts || enabledHosts()
  const manifestInfo = await loadManifest({
    forceRefresh: options.forceRefresh,
    hosts: options.hosts,
    waveDelay: options.waveDelay,
    timeout: options.timeout
  })
  const manifest = manifestInfo.manifest
  const deadline = Date.now() + (options.budget || TOTAL_BUDGET)

  if (!options.forceRefresh) {
    const cached = await readCachedRecords(manifest)
    if (cached) {
      return {
        records: cached,
        fromCache: true,
        degraded: false,
        version: manifest.version,
        manifest,
        sources: {}
      }
    }
  }

  try {
    const result = await fetchAllChunks(manifest, hosts, options.onProgress, deadline)
    const previous = getPreviousManifest()
    await cache.pruneVersions(
      [manifest.version, previous && previous.version].filter(Boolean)
    )
    return {
      records: result.records,
      fromCache: false,
      degraded: false,
      version: manifest.version,
      manifest,
      sources: result.sources
    }
  } catch (error) {
    // 不混版本：整体回退上一版本的完整缓存
    const previous = getPreviousManifest()
    if (previous && previous.version !== manifest.version) {
      const cached = await readCachedRecords(previous)
      if (cached) {
        return {
          records: cached,
          fromCache: true,
          degraded: true,
          version: previous.version,
          manifest: previous,
          sources: {},
          error
        }
      }
    }
    throw error
  }
}

/**
 * 测试/调试用：清空 manifest、分片缓存、健康度与在途计数。
 */
export async function clearAllCaches() {
  await cache.clearAll()
  clearManifestCache()
  resetHealth()
  resetInFlight()
}
