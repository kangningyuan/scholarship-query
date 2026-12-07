#!/usr/bin/env node
/**
 * 发布后冒烟校验
 *
 * 背景：jsDelivr 不同边缘节点的 manifest 缓存刷新速度不一致。
 * 新 tag 发布后，可能一个域名已经是新版本，另一个域名还在返回旧 manifest。
 * 这不是数据错误，不应让整个 workflow 变红。
 *
 * 策略：
 *   - 每个域名独立校验，最多等待 RETRY_WINDOW_MS；
 *   - 只要至少一个域名在窗口内提供新版本且全部分片校验通过，就算成功；
 *   - 仍在缓存的域名输出 ⚠️ 警告，不影响退出码；
 *   - 所有域名都失败才退出码 1。
 *
 * 用法：
 *   node scripts/smoke-test.js --version <tag> [--host <base> ...]
 */

import crypto from 'node:crypto'
import process from 'node:process'

const DEFAULT_HOSTS = [
  'https://fastly.jsdelivr.net/gh/shuping1939/scholarship-query',
  'https://cdn.jsdmirror.com/gh/shuping1939/scholarship-query'
]

const RETRY_WINDOW_MS = 60 * 1000
const RETRY_INTERVAL_MS = 5000

function parseArgs(argv) {
  const args = { hosts: [] }
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--version') args.version = argv[++i]
    else if (argv[i] === '--host') args.hosts.push(argv[++i])
  }
  return args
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

async function verifyHost(base, version) {
  const deadline = Date.now() + RETRY_WINDOW_MS
  let lastError = null

  while (Date.now() < deadline) {
    try {
      const manifestUrl = `${base}@main/data_v2/manifest.json?t=${Date.now()}`
      const manifestBuffer = await fetchOnce(manifestUrl)
      const manifest = JSON.parse(manifestBuffer.toString('utf8'))

      if (manifest.version !== version) {
        throw new Error(
          `manifest 尚未刷新：期望 ${version}，当前边缘仍为 ${manifest.version}`
        )
      }

      let total = 0
      for (const chunk of manifest.chunks) {
        const url = `${base}@${version}/data_v2/${chunk.name}`
        const buffer = await fetchOnce(url)
        const sha256 = crypto.createHash('sha256').update(buffer).digest('base64')
        const records = JSON.parse(buffer.toString('utf8'))

        if (buffer.length !== chunk.size) throw new Error(`${chunk.name} size 不一致`)
        if (records.length !== chunk.records) throw new Error(`${chunk.name} records 不一致`)
        if (sha256 !== chunk.sha256) throw new Error(`${chunk.name} sha256 不一致`)
        if (!Array.isArray(records)) throw new Error(`${chunk.name} 不是数组`)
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

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.version) {
    console.error('❌ 缺少 --version')
    process.exit(1)
  }

  const hosts = args.hosts.length ? args.hosts : DEFAULT_HOSTS

  const results = await Promise.all(
    hosts.map(async (host) => {
      try {
        const result = await verifyHost(host, args.version)
        return { host, ok: true, ...result }
      } catch (error) {
        return { host, ok: false, error: error.message }
      }
    })
  )

  for (const result of results) {
    if (result.ok) {
      console.log(`✅ ${result.host} → ${result.chunks} 片 / ${result.records} 条`)
    } else {
      console.warn(`⚠️ ${result.host} → ${result.error}`)
    }
  }

  if (!results.some((result) => result.ok)) {
    console.error('❌ 没有任何域名在等待窗口内提供新版本，请检查发布结果')
    process.exit(1)
  }

  if (results.some((result) => !result.ok)) {
    console.warn('⚠️ 部分域名仍在缓存刷新中；客户端会自动回退，不影响已生效域名')
  } else {
    console.log('✅ 全部域名已生效')
  }
}

main()
