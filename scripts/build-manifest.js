#!/usr/bin/env node
/**
 * 为 data_v2/ 生成 manifest.json
 *
 * 用法：
 *   node scripts/build-manifest.js --version data-v2-20261207T101500Z \
 *                                  --source <source-commit> \
 *                                  [--dir data_v2] [--generated-at ISO]
 *
 * manifest 是客户端唯一契约：分片列表、体积、记录数、SHA-256 都在这里。
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import process from 'node:process'

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith('--')) continue
    const key = token.slice(2)
    const value = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : 'true'
    args[key] = value
    if (value !== 'true') i += 1
  }
  return args
}

function fail(message) {
  console.error('❌ ' + message)
  process.exit(1)
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const dir = args.dir || 'data_v2'
  const version = args.version
  if (!version || version === 'true') fail('缺少 --version')
  if (!fs.existsSync(dir)) fail(`目录不存在: ${dir}`)

  const files = fs
    .readdirSync(dir)
    .filter((name) => /^chunk_\d{3}\.json$/.test(name))
    .sort()
  if (!files.length) fail(`${dir}/ 下没有 chunk_*.json`)

  // 分片名称必须连续，避免"缺片但 manifest 看起来正常"
  files.forEach((name, index) => {
    const expected = `chunk_${String(index).padStart(3, '0')}.json`
    if (name !== expected) fail(`分片名称不连续：期望 ${expected}，实际 ${name}`)
  })

  const chunks = []
  let totalRecords = 0

  for (const name of files) {
    const filePath = path.join(dir, name)
    const buffer = fs.readFileSync(filePath)

    let records
    try {
      records = JSON.parse(buffer.toString('utf8'))
    } catch (error) {
      fail(`${name} JSON 解析失败: ${error.message}`)
    }
    if (!Array.isArray(records)) fail(`${name} 不是 JSON 数组`)
    if (!records.length) fail(`${name} 是空分片`)

    totalRecords += records.length
    chunks.push({
      name,
      size: buffer.length,
      records: records.length,
      sha256: crypto.createHash('sha256').update(buffer).digest('base64')
    })
  }

  const manifest = {
    schema: 1,
    version,
    sourceCommit: args.source && args.source !== 'true' ? args.source : '',
    generatedAt:
      args['generated-at'] && args['generated-at'] !== 'true'
        ? args['generated-at']
        : new Date().toISOString(),
    totalRecords,
    chunks
  }

  const output = JSON.stringify(manifest, null, 2) + '\n'
  fs.writeFileSync(path.join(dir, 'manifest.json'), output)

  console.log(
    JSON.stringify(
      {
        version,
        totalRecords,
        chunks: chunks.length,
        bytes: chunks.reduce((sum, chunk) => sum + chunk.size, 0)
      },
      null,
      2
    )
  )
  console.log('✅ manifest.json 已生成')
}

main()
