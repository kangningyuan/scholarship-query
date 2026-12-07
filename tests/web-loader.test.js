import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

import { loadAll, clearAllCaches } from '../js/dataLoader.js'
import { verifyChunk } from '../js/integrity.js'
import { validateManifest, raceManifest } from '../js/manifest.js'
import { buildManifestUrl, buildChunkUrl } from '../js/hosts.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// 记录数随数据更新变化，直接以本地 manifest 为准，避免每次更新数据都要改测试
const LOCAL_MANIFEST = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'data_v2', 'manifest.json'), 'utf8')
)
const EXPECTED_RECORDS = LOCAL_MANIFEST.totalRecords

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
}

function makeServer(rootDir, options = {}) {
  return http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost')
    const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '')

    if (relative.includes('..')) {
      response.statusCode = 403
      response.end('forbidden')
      return
    }

    const fileName = path.basename(relative)
    if (options.failChunks && options.failChunks.has(fileName)) {
      response.statusCode = 503
      response.end('unavailable')
      return
    }

    const filePath = path.join(rootDir, relative)
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      response.statusCode = 404
      response.end('not found')
      return
    }

    let buffer = fs.readFileSync(filePath)
    if (options.manifestOverride && fileName === 'manifest.json') {
      buffer = Buffer.from(options.manifestOverride, 'utf8')
    }
    if (options.mutateChunk && fileName === options.mutateChunk) {
      // 保持 JSON 合法，但内容/体积/哈希都变了
      buffer = Buffer.from(buffer.toString('utf8').replace('"name":"', '"name":"X'), 'utf8')
    }

    const respond = () => {
      response.setHeader('Content-Type', 'application/json; charset=utf-8')
      response.end(buffer)
    }

    if (options.delayMs && fileName === options.delayChunk) {
      setTimeout(respond, options.delayMs)
    } else {
      respond()
    }
  })
}

function host(port, id, wave) {
  return {
    id,
    type: 'origin',
    base: `http://127.0.0.1:${port}`,
    priority: 0,
    wave: wave || 0,
    enabled: true
  }
}

function close(server) {
  return new Promise((resolve) => server.close(resolve))
}

test('origin URL 使用相对路径，兼容子路径部署', () => {
  const origin = { id: 'origin', type: 'origin', base: '', enabled: true }
  assert.match(buildManifestUrl(origin), /^\.\/data_v2\/manifest\.json\?t=\d+$/)
  assert.equal(
    buildChunkUrl(origin, 'data-v2-test', 'chunk_000.json'),
    './data_v2/chunk_000.json?v=data-v2-test'
  )
})

test('扩展域名 URL：jsdelivr / raw 前缀代理 / githack 使用同一 tag', () => {
  const jsdelivr = {
    id: 'jsd',
    type: 'jsdelivr',
    base: 'https://fastly.jsdelivr.net/gh/o/r',
    enabled: true
  }
  const proxy = {
    id: 'proxy',
    type: 'rawproxy',
    base: 'https://gh-proxy.com/https://raw.githubusercontent.com/o/r',
    enabled: true
  }
  const githack = {
    id: 'githack',
    type: 'raw',
    base: 'https://rawcdn.githack.com/o/r',
    enabled: true
  }
  const ref = 'data-v2-20261207T143705Z-1'

  assert.match(
    buildManifestUrl(jsdelivr),
    /^https:\/\/fastly\.jsdelivr\.net\/gh\/o\/r@main\/data_v2\/manifest\.json\?t=\d+$/
  )
  assert.equal(
    buildChunkUrl(jsdelivr, ref, 'chunk_000.json'),
    `https://fastly.jsdelivr.net/gh/o/r@${ref}/data_v2/chunk_000.json`
  )

  assert.match(
    buildManifestUrl(proxy),
    /^https:\/\/gh-proxy\.com\/https:\/\/raw\.githubusercontent\.com\/o\/r\/main\/data_v2\/manifest\.json\?t=\d+$/
  )
  assert.equal(
    buildChunkUrl(proxy, ref, 'chunk_000.json'),
    `https://gh-proxy.com/https://raw.githubusercontent.com/o/r/${ref}/data_v2/chunk_000.json`
  )

  assert.equal(
    buildChunkUrl(githack, ref, 'chunk_000.json'),
    `https://rawcdn.githack.com/o/r/${ref}/data_v2/chunk_000.json`
  )
})

test('manifest 竞速：先到的 seed/main 不会抢答真实 tag', async () => {
  await clearAllCaches()

  // seed 必须显式使用弱版本 "main"，不能直接拿本地 manifest（它已是真实 tag）
  const seedManifest = Object.assign({}, LOCAL_MANIFEST, { version: 'main' })
  const tagManifest = Object.assign({}, LOCAL_MANIFEST, { version: 'fixture-tag-1' })

  const serverA = makeServer(ROOT, { manifestOverride: JSON.stringify(seedManifest) })
  const serverB = makeServer(ROOT, { manifestOverride: JSON.stringify(tagManifest) })
  const [portA, portB] = await Promise.all([listen(serverA), listen(serverB)])

  try {
    const result = await loadAll({
      hosts: [host(portA, 'a', 0), host(portB, 'b', 1)],
      budget: 15000
    })
    assert.equal(result.version, 'fixture-tag-1')
    assert.equal(result.records.length, EXPECTED_RECORDS)
  } finally {
    await Promise.all([close(serverA), close(serverB)])
  }
})

test('manifest 校验拒绝非法结构', () => {
  assert.throws(() => validateManifest({ schema: 1, version: 'x', chunks: [] }, false))
  assert.throws(() =>
    validateManifest(
      {
        schema: 1,
        version: 'x',
        totalRecords: 1,
        chunks: [{ name: 'bad.json', size: 1, records: 1, sha256: 'x' }]
      },
      false
    )
  )
})

test('多个真实 tag：选择 generatedAt 最新的版本，避免旧边缘抢答', async () => {
  const oldManifest = Object.assign({}, LOCAL_MANIFEST, {
    version: 'fixture-old-tag',
    generatedAt: '2026-12-07T10:00:00.000Z'
  })
  const newManifest = Object.assign({}, LOCAL_MANIFEST, {
    version: 'fixture-new-tag',
    generatedAt: '2026-12-07T14:00:00.000Z'
  })

  const serverOld = makeServer(ROOT, { manifestOverride: JSON.stringify(oldManifest) })
  const serverNew = makeServer(ROOT, { manifestOverride: JSON.stringify(newManifest) })
  const [oldPort, newPort] = await Promise.all([listen(serverOld), listen(serverNew)])

  try {
    const result = await raceManifest({
      hosts: [host(oldPort, 'old', 0), host(newPort, 'new', 1)],
      waveDelay: 20,
      tagSettleMs: 300
    })
    assert.equal(result.manifest.version, 'fixture-new-tag')
  } finally {
    await Promise.all([close(serverOld), close(serverNew)])
  }
})

test('多域名分片合并：分片可以来自不同 CDN，合并结果完整', async () => {
  await clearAllCaches()

  const serverA = makeServer(ROOT)
  const serverB = makeServer(ROOT)
  const [portA, portB] = await Promise.all([listen(serverA), listen(serverB)])

  try {
    const result = await loadAll({
      hosts: [host(portA, 'a', 0), host(portB, 'b', 1)],
      budget: 15000
    })

    assert.equal(result.records.length, EXPECTED_RECORDS)
    assert.equal(Object.keys(result.sources).length, 8)
    assert.equal(new Set(Object.values(result.sources)).size, 2, '应当同时使用两个域名')

    const versions = new Set(result.records.map((item) => item.full_id))
    assert.ok(versions.size > 0)
  } finally {
    await Promise.all([close(serverA), close(serverB)])
  }
})

test('分片缓存：域名全部关闭后仍可秒开', async () => {
  const serverA = makeServer(ROOT)
  const serverB = makeServer(ROOT)
  const [portA, portB] = await Promise.all([listen(serverA), listen(serverB)])

  await clearAllCaches()
  const first = await loadAll({
    hosts: [host(portA, 'a', 0), host(portB, 'b', 1)],
    budget: 15000
  })
  assert.equal(first.records.length, EXPECTED_RECORDS)
  assert.equal(first.fromCache, false)

  await Promise.all([close(serverA), close(serverB)])

  const second = await loadAll({
    hosts: [host(portA, 'a', 0), host(portB, 'b', 1)],
    budget: 5000
  })
  assert.equal(second.fromCache, true)
  assert.equal(second.records.length, EXPECTED_RECORDS)
})

test('篡改分片会被 SHA-256/长度校验拒绝，换源后成功', async () => {
  await clearAllCaches()

  const bad = makeServer(ROOT, { mutateChunk: 'chunk_000.json' })
  const good = makeServer(ROOT)
  const [badPort, goodPort] = await Promise.all([listen(bad), listen(good)])

  try {
    // 只有被篡改的源：必须失败，不能把坏数据当成功
    await assert.rejects(
      loadAll({ hosts: [host(badPort, 'bad', 0)], budget: 10000 }),
      /完整性校验失败|分片加载失败|全部失败/
    )

    // 加入正确源：应当成功
    const result = await loadAll({
      hosts: [host(badPort, 'bad', 0), host(goodPort, 'good', 0)],
      budget: 15000
    })
    assert.equal(result.records.length, EXPECTED_RECORDS)
  } finally {
    await Promise.all([close(bad), close(good)])
  }
})

test('动态分片数量：manifest 写几片就加载几片，无硬编码', async () => {
  const fixtureRoot = path.join(ROOT, 'tests', 'tmp-dynamic')
  const dataDir = path.join(fixtureRoot, 'data_v2')
  fs.rmSync(fixtureRoot, { recursive: true, force: true })
  fs.mkdirSync(dataDir, { recursive: true })

  const chunkRecords = [
    [{ name: '甲', full_id: '1/1', base_id: '1', period: '1', year: '2000', pinyin: 'jia' }],
    [{ name: '乙', full_id: '2/1', base_id: '2', period: '1', year: '2001', pinyin: 'yi' }],
    [{ name: '丙', full_id: '3/1', base_id: '3', period: '1', year: '2002', pinyin: 'bing' }]
  ]

  const chunks = chunkRecords.map((records, index) => {
    const name = `chunk_${String(index).padStart(3, '0')}.json`
    const buffer = Buffer.from(JSON.stringify(records), 'utf8')
    fs.writeFileSync(path.join(dataDir, name), buffer)
    return {
      name,
      size: buffer.length,
      records: records.length,
      sha256: crypto.createHash('sha256').update(buffer).digest('base64')
    }
  })

  const totalRecords = chunkRecords.reduce((sum, records) => sum + records.length, 0)
  fs.writeFileSync(
    path.join(dataDir, 'manifest.json'),
    JSON.stringify(
      {
        schema: 1,
        version: 'fixture-1',
        sourceCommit: 'fixture',
        generatedAt: '2026-12-07T00:00:00.000Z',
        totalRecords,
        chunks
      },
      null,
      2
    )
  )

  const server = makeServer(fixtureRoot)
  const port = await listen(server)

  try {
    await clearAllCaches()
    const result = await loadAll({
      hosts: [host(port, 'fixture', 0)],
      forceRefresh: true,
      budget: 5000
    })
    assert.equal(result.records.length, 3)
    assert.equal(Object.keys(result.sources).length, 3)
    assert.deepEqual(
      result.records.map((item) => item.name),
      ['甲', '乙', '丙']
    )
  } finally {
    await close(server)
    fs.rmSync(fixtureRoot, { recursive: true, force: true })
  }
})
