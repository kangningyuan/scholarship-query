#!/usr/bin/env node
/**
 * 从 data/ 派生 data_v2/
 *
 * 设计目标：
 *   1. 数据源仍是 data/chunk_*.json，数据维护流程完全不变；
 *   2. 分片数量由脚本按目标体积自动决定，客户端不感知；
 *   3. 只保留页面/搜索真正用到的字段，去掉缩进；
 *   4. 输出稳定：同样的输入产生同样的输出，便于 CI 判断是否有变化。
 *
 * 用法：node scripts/build-v2.js
 */

import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const SOURCE_DIR = 'data'
const OUT_DIR = 'data_v2'
const TARGET_CHUNK_BYTES = 140 * 1024
const MAX_CHUNKS = 200

// 字段白名单：与 docs/data-contract.md 保持一致
// 说明：full_id 不能由 base_id + '/' + period 推导（线上有 70 条例外）
const FIELDS = ['name', 'full_id', 'base_id', 'period', 'year', 'pinyin']
const REQUIRED = ['name', 'full_id', 'period', 'pinyin']

function fail(message) {
  console.error('❌ ' + message)
  process.exit(1)
}

function listChunkFiles(dir) {
  if (!fs.existsSync(dir)) fail(`目录不存在: ${dir}`)
  return fs
    .readdirSync(dir)
    .filter((name) => /^chunk_\d{3}\.json$/.test(name))
    .sort()
}

function main() {
  const sourceFiles = listChunkFiles(SOURCE_DIR)
  if (!sourceFiles.length) fail(`${SOURCE_DIR}/ 下没有 chunk_*.json`)

  const records = []
  let duplicateFullIds = 0
  const seenFullIds = new Set()

  for (const file of sourceFiles) {
    const filePath = path.join(SOURCE_DIR, file)
    let parsed
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    } catch (error) {
      fail(`${file} JSON 解析失败: ${error.message}`)
    }
    if (!Array.isArray(parsed)) fail(`${file} 不是 JSON 数组`)

    parsed.forEach((item, index) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        fail(`${file}[${index}] 不是对象`)
      }
      for (const key of REQUIRED) {
        if (item[key] === undefined || item[key] === null || String(item[key]).trim() === '') {
          fail(`${file}[${index}] 缺少必填字段 ${key}`)
        }
      }

      const slim = {}
      for (const key of FIELDS) {
        slim[key] = item[key] === undefined || item[key] === null ? '' : String(item[key])
      }

      if (seenFullIds.has(slim.full_id)) duplicateFullIds += 1
      seenFullIds.add(slim.full_id)
      records.push(slim)
    })
  }

  // 先算总字节数，再决定分片数，让每片尽量均衡（避免出现 12KB 的尾巴分片）
  const totalBytes =
    records.reduce((sum, record) => sum + Buffer.byteLength(JSON.stringify(record), 'utf8'), 0) +
    records.length +
    1

  let chunkCount = Math.max(1, Math.round(totalBytes / TARGET_CHUNK_BYTES))
  const MAX_CHUNK_BYTES = 200 * 1024

  function splitByCount(count) {
    const perChunk = Math.ceil(records.length / count)
    const result = []
    for (let i = 0; i < records.length; i += perChunk) {
      result.push(records.slice(i, i + perChunk))
    }
    return result
  }

  let chunks = splitByCount(chunkCount)
  // 个别记录特别大时，按数量切片可能超上限；逐步增加片数直到满足
  while (
    chunkCount < records.length &&
    chunks.some((chunk) => Buffer.byteLength(JSON.stringify(chunk), 'utf8') > MAX_CHUNK_BYTES)
  ) {
    chunkCount += 1
    chunks = splitByCount(chunkCount)
  }

  if (chunks.length > MAX_CHUNKS) {
    fail(`分片数量 ${chunks.length} 超过上限 ${MAX_CHUNKS}，请检查数据`)
  }

  fs.mkdirSync(OUT_DIR, { recursive: true })

  let changed = false
  const expected = new Set()
  const chunkSizes = []

  chunks.forEach((chunk, index) => {
    const name = `chunk_${String(index).padStart(3, '0')}.json`
    expected.add(name)
    const content = JSON.stringify(chunk)
    const filePath = path.join(OUT_DIR, name)
    const previous = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null
    if (previous !== content) {
      fs.writeFileSync(filePath, content)
      changed = true
    }
    chunkSizes.push({ name, bytes: Buffer.byteLength(content, 'utf8'), records: chunk.length })
  })

  // 数据变少时清理多余分片，避免这些旧分片继续被 manifest 漏进来
  for (const name of fs.readdirSync(OUT_DIR)) {
    if (/^chunk_\d{3}\.json$/.test(name) && !expected.has(name)) {
      fs.unlinkSync(path.join(OUT_DIR, name))
      changed = true
    }
  }

  const outputRecords = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  if (outputRecords !== records.length) {
    fail(`记录数不一致：输入 ${records.length}，输出 ${outputRecords}`)
  }

  console.log(
    JSON.stringify(
      {
        sourceFiles: sourceFiles.length,
        records: records.length,
        duplicateFullIds,
        outputChunks: chunks.length,
        chunkSizes,
        changed
      },
      null,
      2
    )
  )
  console.log(changed ? '✅ data_v2 已更新' : 'ℹ️ data_v2 无变化')
}

main()
