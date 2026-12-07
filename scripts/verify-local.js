#!/usr/bin/env node
/**
 * 本地一致性校验：manifest 里的 size / records / sha256 必须与分片文件一致。
 *
 * 用法：node scripts/verify-local.js [--dir data_v2]
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import process from 'node:process'

function fail(message) {
  console.error('❌ ' + message)
  process.exit(1)
}

function parseDir() {
  const index = process.argv.indexOf('--dir')
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : 'data_v2'
}

function main() {
  const dir = parseDir()
  const manifestPath = path.join(dir, 'manifest.json')
  if (!fs.existsSync(manifestPath)) fail(`缺少 ${manifestPath}`)

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  if (!Array.isArray(manifest.chunks) || !manifest.chunks.length) fail('manifest.chunks 为空')

  let total = 0
  for (const chunk of manifest.chunks) {
    const filePath = path.join(dir, chunk.name)
    if (!fs.existsSync(filePath)) fail(`缺少分片 ${chunk.name}`)

    const buffer = fs.readFileSync(filePath)
    const records = JSON.parse(buffer.toString('utf8'))
    const sha256 = crypto.createHash('sha256').update(buffer).digest('base64')

    if (buffer.length !== chunk.size) fail(`${chunk.name} size 不一致`)
    if (!Array.isArray(records)) fail(`${chunk.name} 不是数组`)
    if (records.length !== chunk.records) fail(`${chunk.name} records 不一致`)
    if (sha256 !== chunk.sha256) fail(`${chunk.name} sha256 不一致`)

    total += records.length
  }

  if (total !== manifest.totalRecords) fail('totalRecords 不一致')

  console.log(
    `✅ 校验通过：${manifest.chunks.length} 片 / ${total} 条 / version=${manifest.version}`
  )
}

main()
