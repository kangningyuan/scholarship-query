#!/usr/bin/env node
/**
 * 发布后冒烟校验
 *
 * 背景：
 *   - tag 指向不可变内容，jsDelivr 对 tag 的解析是即时的，适合做发布完整性校验；
 *   - manifest 走 @main，jsDelivr 对分支的缓存最长 12 小时，purge 只是尽力而为。
 *     分支传播慢不是数据错误，不应让整个 workflow 变红。
 *
 * 策略：
 *   1) 必检（fatal）：读取本地 data_v2/manifest.json，从各 CDN 的
 *      @<version>（jsDelivr）或 /<version>/（raw / 前缀代理）拉取全部分片，
 *      校验 size / records / sha256。
 *      至少一个域名在窗口内全部通过才算成功；所有域名都失败才退出码 1。
 *   2) 告警（non-fatal）：检查各域名 @main（或 /main/）manifest 是否已是新版本。
 *      未刷新只输出 ⚠️，不影响退出码——客户端还有 origin/raw 等域名兜底。
 *
 * 用法：
 *   node scripts/smoke-test.js [--manifest data_v2/manifest.json] [--host <base> ...]
 *                              [--integrity-window 60] [--propagation-window 60]
 *                              [--no-propagation]
 *
 *   --version <tag> 仍兼容旧调用：用于覆盖 manifest 中的 version。
 */

import fs from 'node:fs'
import crypto from 'node:crypto'
import process from 'node:process'

const REPO = 'shuping1939/scholarship-query'
const RAW = `https://raw.githubusercontent.com/${REPO}`

// 至少覆盖 jsDelivr 边缘、国内镜像和 raw 前缀代理三类 URL 规则。
// 任一域名全部通过即可；单个域名失败只告警。
const DEFAULT_HOSTS = [
  { id: 'fastly', type: 'jsdelivr', base: `https://fastly.jsdelivr.net/gh/${REPO}` },
  { id: 'jsdmirror', type: 'jsdelivr', base: `https://cdn.jsdmirror.com/gh/${REPO}` },
  { id: 'ghproxy', type: 'raw', base: `https://gh-proxy.com/${RAW}` },
  { id: 'v6ghproxy', type: 'raw', base: `https://v6.gh-proxy.org/${RAW}` },
  { id: 'hkghproxy', type: 'raw', base: `https://hk.gh-proxy.org/${RAW}` },
  { id: 'raw', type: 'raw', base: RAW }
]

const DEFAULT_MANIFEST = 'data_v2/manifest.json'
const DEFAULT_INTEGRITY_WINDOW_S = 60
const DEFAULT_PROPAGATION_WINDOW_S = 60
const RETRY_INTERVAL_MS = 5000

function parseArgs(argv) {
  const args = { hosts: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--version') args.version = argv[++i]
    else if (token === '--manifest') args.manifest = argv[++i]
    else if (token === '--host') args.hosts.push(argv[++i])
    else if (token === '--integrity-window') args.integrityWindow = Number(argv[++i])
    else if (token === '--propagation-window') args.propagationWindow = Number(argv[++i])
    else if (token === '--no-propagation') args.noPropagation = true
  }
  return args
}

function fail(message) {
  console.error('❌ ' + message)
  process.exit(1)
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function fetchOnce(url) {
  const response = await fetch(url, { cache: 'no-store' })
  if (!response.ok) {
    const error = new Error(`HTTP ${response.status}`)
    error.status = response.status
    throw error
  }
  return Buffer.from(await response.arrayBuffer())
}

function loadManifest(file) {
  if (!fs.existsSync(file)) fail(`缺少 ${file}`)
  let manifest
  try {
    manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    fail(`${file} JSON 解析失败: ${error.message}`)
  }
  if (!manifest.version || manifest.version === 'main') {
    fail(`${file} 的 version 仍是 seed/main，不能用于发布校验`)
  }
  if (!Array.isArray(manifest.chunks) || !manifest.chunks.length) {
    fail(`${file} 的 chunks 为空`)
  }
  return manifest
}

function buildChunkUrl(host, version, name) {
  return host.type === 'jsdelivr'
    ? `${host.base}@${version}/data_v2/${name}`
    : `${host.base}/${version}/data_v2/${name}`
}

function buildManifestUrl(host) {
  return host.type === 'jsdelivr'
    ? `${host.base}@main/data_v2/manifest.json?t=${Date.now()}`
    : `${host.base}/main/data_v2/manifest.json?t=${Date.now()}`
}

/**
 * 必检：用不可变 tag 校验分片内容。
 */
async function verifyHostChunks(host, manifest, version, windowMs) {
  const deadline = Date.now() + windowMs
  let lastError = null

  while (Date.now() < deadline) {
    try {
      let total = 0
      for (const chunk of manifest.chunks) {
        const url = buildChunkUrl(host, version, chunk.name)
        const buffer = await fetchOnce(url)
        const sha256 = crypto.createHash('sha256').update(buffer).digest('base64')
        const records = JSON.parse(buffer.toString('utf8'))

        if (buffer.length !== chunk.size) throw new Error(`${chunk.name} size 不一致`)
        if (sha256 !== chunk.sha256) throw new Error(`${chunk.name} sha256 不一致`)
        if (!Array.isArray(records)) throw new Error(`${chunk.name} 不是数组`)
        if (records.length !== chunk.records) throw new Error(`${chunk.name} records 不一致`)
        total += records.length
      }

      if (total !== manifest.totalRecords) throw new Error('totalRecords 不一致')
      return { chunks: manifest.chunks.length, records: total }
    } catch (error) {
      lastError = error
      await delay(RETRY_INTERVAL_MS)
    }
  }

  throw lastError || new Error('等待超时')
}

/**
 * 告警：@main 的 manifest 是否已经指向新版本。
 */
async function checkPropagation(host, version, windowMs) {
  const deadline = Date.now() + windowMs
  let lastError = null

  while (Date.now() < deadline) {
    try {
      const url = buildManifestUrl(host)
      const manifest = JSON.parse((await fetchOnce(url)).toString('utf8'))
      if (manifest.version === version) return { ok: true, version: manifest.version }
      lastError = new Error(`@main 仍为 ${manifest.version}`)
    } catch (error) {
      lastError = error
    }
    await delay(RETRY_INTERVAL_MS)
  }

  return { ok: false, error: (lastError && lastError.message) || '等待超时' }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const manifest = loadManifest(args.manifest || DEFAULT_MANIFEST)
  const version = args.version || manifest.version

  if (args.version && args.version !== manifest.version) {
    console.warn(
      `⚠️ --version=${args.version} 与本地 manifest.version=${manifest.version} 不一致，以 --version 为准`
    )
  }

  const hosts = args.hosts.length
    ? args.hosts.map((base, index) => ({
        id: `custom-${index + 1}`,
        type: /jsdelivr\.net|jsdmirror\.com/.test(base) ? 'jsdelivr' : 'raw',
        base
      }))
    : DEFAULT_HOSTS
  const integrityWindowMs =
    (Number.isFinite(args.integrityWindow) ? args.integrityWindow : DEFAULT_INTEGRITY_WINDOW_S) * 1000
  const propagationWindowMs =
    (Number.isFinite(args.propagationWindow)
      ? args.propagationWindow
      : DEFAULT_PROPAGATION_WINDOW_S) * 1000

  const integrityPromise = Promise.all(
    hosts.map(async (host) => {
      try {
        return { host, ok: true, ...(await verifyHostChunks(host, manifest, version, integrityWindowMs)) }
      } catch (error) {
        return { host, ok: false, error: error.message }
      }
    })
  )

  const propagationPromise = args.noPropagation
    ? Promise.resolve(null)
    : Promise.all(
        hosts.map(async (host) => {
          try {
            return { host, ...(await checkPropagation(host, version, propagationWindowMs)) }
          } catch (error) {
            return { host, ok: false, error: error.message }
          }
        })
      )

  const [integrity, propagation] = await Promise.all([integrityPromise, propagationPromise])

  console.log(`\n=== 分片完整性（@${version}，不可变）===`)
  for (const result of integrity) {
    if (result.ok) {
      console.log(`✅ ${result.host.id} → ${result.chunks} 片 / ${result.records} 条`)
    } else {
      console.warn(`⚠️ ${result.host.id} → ${result.error}`)
    }
  }

  const integrityOk = integrity.some((result) => result.ok)
  if (!integrityOk) {
    console.error('❌ 没有任何域名能提供完整且校验通过的新版本分片，请检查发布结果')
    process.exit(1)
  }

  if (propagation) {
    console.log('\n=== manifest 传播（@main，仅告警）===')
    for (const result of propagation) {
      if (result.ok) {
        console.log(`✅ ${result.host.id} → @main 已指向 ${version}`)
      } else {
        console.warn(
          `⚠️ ${result.host.id} → ${result.error}（jsDelivr 分支缓存最长 12 小时；客户端可从 origin/raw 兜底）`
        )
      }
    }
    if (propagation.every((result) => !result.ok)) {
      console.warn('⚠️ 所有 CDN 的 @main manifest 仍未刷新；发布本身成功，数据会在缓存过期后生效')
    }
  }

  console.log('\n✅ 冒烟校验通过')
}

main()
