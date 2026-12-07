#!/usr/bin/env node
/**
 * 发布后冒烟校验：从线上 CDN 拉取 manifest 与全部分片，逐项比对。
 *
 * 用法：
 *   node scripts/smoke-test.js --version <tag> [--host <base> ...]
 *
 * 默认检查 fastly / jsdmirror 两个源；任一源失败即退出码 1。
 */

import crypto from 'node:crypto'
import process from 'node:process'

const DEFAULT_HOSTS = [
  'https://fastly.jsdelivr.net/gh/shuping1939/scholarship-query',
  'https://cdn.jsdmirror.com/gh/shuping1939/scholarship-query'
]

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

async function fetchBuffer(url, attempts = 3) {
  let lastError
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(url, { cache: 'no-store' })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return Buffer.from(await response.arrayBuffer())
    } catch (error) {
      lastError = error
      if (attempt < attempts - 1) await delay(500 * Math.pow(2, attempt))
    }
  }
  throw lastError
}

async function verifyHost(base, version) {
  const manifestUrl = `${base}@main/data_v2/manifest.json?t=${Date.now()}`
  const manifestBuffer = await fetchBuffer(manifestUrl)
  const manifest = JSON.parse(manifestBuffer.toString('utf8'))

  if (manifest.version !== version) {
    throw new Error(`manifest version 不一致：期望 ${version}，实际 ${manifest.version}`)
  }

  let total = 0
  for (const chunk of manifest.chunks) {
    const url = `${base}@${version}/data_v2/${chunk.name}`
    const buffer = await fetchBuffer(url)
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
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.version) {
    console.error('❌ 缺少 --version')
    process.exit(1)
  }

  const hosts = args.hosts.length ? args.hosts : DEFAULT_HOSTS
  let failed = 0

  for (const host of hosts) {
    try {
      const result = await verifyHost(host, args.version)
      console.log(`✅ ${host} → ${result.chunks} 片 / ${result.records} 条`)
    } catch (error) {
      failed += 1
      console.error(`❌ ${host} → ${error.message}`)
    }
  }

  if (failed) process.exit(1)
  console.log('✅ 冒烟校验通过')
}

main()
