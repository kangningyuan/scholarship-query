#!/usr/bin/env node
/**
 * 刷新并验证 CDN 传播
 *
 * 背景：
 *   - 数据发布使用不可变 tag，分片内容立即可用（由 smoke-test.js 校验）；
 *   - 客户端先读 @main 的 manifest，再按 manifest.version 读分片；
 *   - jsDelivr 对分支引用缓存最长 12 小时，且 purge 对 @main 并不可靠
 *     （可靠的是 tag / @latest 这类不可变或版本别名）。
 *
 * 所以本步骤的定位是「尽力刷新 + 有界等待」：
 *   - 先调用 jsDelivr purge（文件 + 分支）；
 *   - 在超时窗口内轮询所有客户端域名的 @main manifest，看是否指向新版本；
 *   - 全部刷新 → 成功；
 *   - 超时 → 只输出 GitHub warning annotation，退出码仍为 0，不把发布标红。
 *
 * 用法：
 *   node scripts/refresh-cdn.js [--manifest data_v2/manifest.json] [--version <tag>]
 *                               [--timeout-minutes 3] [--interval-seconds 15]
 *                               [--host <base> ...] [--no-purge]
 *
 * 手动全量刷新：在 GitHub Actions 里 workflow_dispatch 运行 Build data v2
 * （即使数据无变化，也会执行本步骤）。
 */

import fs from 'node:fs'
import process from 'node:process'

const REPO = 'shuping1939/scholarship-query'

const DEFAULT_HOSTS = [
  { id: 'fastly', type: 'jsdelivr', base: `https://fastly.jsdelivr.net/gh/${REPO}` },
  { id: 'testingcf', type: 'jsdelivr', base: `https://testingcf.jsdelivr.net/gh/${REPO}` },
  { id: 'gcore', type: 'jsdelivr', base: `https://gcore.jsdelivr.net/gh/${REPO}` },
  { id: 'cdnjsdelivr', type: 'jsdelivr', base: `https://cdn.jsdelivr.net/gh/${REPO}` },
  { id: 'jsdmirror', type: 'jsdelivr', base: `https://cdn.jsdmirror.com/gh/${REPO}` },
  {
    id: 'ghproxy',
    type: 'raw',
    base: `https://gh-proxy.com/https://raw.githubusercontent.com/${REPO}`
  },
  {
    id: 'v6ghproxy',
    type: 'raw',
    base: `https://v6.gh-proxy.org/https://raw.githubusercontent.com/${REPO}`
  },
  {
    id: 'hkghproxy',
    type: 'raw',
    base: `https://hk.gh-proxy.org/https://raw.githubusercontent.com/${REPO}`
  },
  { id: 'raw', type: 'raw', base: `https://raw.githubusercontent.com/${REPO}` }
]

const PURGE_TARGETS = [
  `https://purge.jsdelivr.net/gh/${REPO}@main/data_v2/manifest.json`,
  `https://purge.jsdelivr.net/gh/${REPO}@main`
]

const DEFAULT_MANIFEST = 'data_v2/manifest.json'
const DEFAULT_TIMEOUT_MINUTES = 3
const DEFAULT_INTERVAL_SECONDS = 15
const PURGE_RETRY_MS = 3 * 60 * 1000
const REQUEST_TIMEOUT_MS = 10 * 1000

function parseArgs(argv) {
  const args = { hosts: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--manifest') args.manifest = argv[++i]
    else if (token === '--version') args.version = argv[++i]
    else if (token === '--timeout-minutes') args.timeoutMinutes = Number(argv[++i])
    else if (token === '--interval-seconds') args.intervalSeconds = Number(argv[++i])
    else if (token === '--host') args.hosts.push(argv[++i])
    else if (token === '--no-purge') args.noPurge = true
  }
  return args
}

function warn(message) {
  // 同时输出到日志和 GitHub Actions annotation（超时不报红）
  console.log(`::warning::${message}`)
  console.warn(`⚠️ ${message}`)
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function fetchText(url) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const response = await fetch(url, { cache: 'no-store', signal: controller.signal })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return await response.text()
  } finally {
    clearTimeout(timer)
  }
}

function loadManifest(file) {
  if (!fs.existsSync(file)) throw new Error(`缺少 ${file}`)
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!manifest.version || manifest.version === 'main') {
    throw new Error(`${file} 的 version 仍是 seed/main，无法验证传播`)
  }
  return manifest
}

function manifestUrl(host) {
  const stamp = Date.now()
  const path = `data_v2/manifest.json?t=${stamp}`
  return host.type === 'jsdelivr' ? `${host.base}@main/${path}` : `${host.base}/main/${path}`
}

async function purgeOnce() {
  let ok = 0
  for (const target of PURGE_TARGETS) {
    try {
      const body = await fetchText(target)
      ok += 1
      console.log(`🧹 purge ${target} → ${body.replace(/\s+/g, ' ').slice(0, 200)}`)
    } catch (error) {
      console.warn(`⚠️ purge ${target} 失败：${error.message}`)
    }
  }
  return ok
}

async function checkHost(host, expectedVersion) {
  try {
    const manifest = JSON.parse(await fetchText(manifestUrl(host)))
    return {
      host,
      version: manifest.version,
      fresh: manifest.version === expectedVersion,
      error: null
    }
  } catch (error) {
    return { host, version: null, fresh: false, error: error.message }
  }
}

function appendSummary(lines) {
  const summaryFile = process.env.GITHUB_STEP_SUMMARY
  if (!summaryFile) return
  try {
    fs.appendFileSync(summaryFile, lines.join('\n') + '\n')
  } catch {
    // 摘要写入失败不影响主流程
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))

  let manifest
  try {
    manifest = loadManifest(args.manifest || DEFAULT_MANIFEST)
  } catch (error) {
    // 本步骤非致命：发布已经成功，这里失败也只在日志/annotation 里提示
    warn(`无法读取本地 manifest，跳过 CDN 传播验证：${error.message}`)
    return
  }

  const expectedVersion = args.version || manifest.version
  const hostList = args.hosts.length
    ? args.hosts.map((base, index) => ({
        id: `custom-${index + 1}`,
        type: base.includes('raw.githubusercontent.com') ? 'raw' : 'jsdelivr',
        base
      }))
    : DEFAULT_HOSTS

  const timeoutMinutes = Number.isFinite(args.timeoutMinutes)
    ? Math.max(0, args.timeoutMinutes)
    : DEFAULT_TIMEOUT_MINUTES
  const intervalMs =
    (Number.isFinite(args.intervalSeconds) ? Math.max(5, args.intervalSeconds) : DEFAULT_INTERVAL_SECONDS) * 1000
  const deadline = Date.now() + timeoutMinutes * 60 * 1000

  console.log(`期望 manifest 版本：${expectedVersion}`)
  console.log(`等待窗口：${timeoutMinutes} 分钟；轮询间隔：${intervalMs / 1000}s`)

  if (!args.noPurge) {
    await purgeOnce()
  } else {
    console.log('ℹ️ --no-purge：跳过 purge 调用')
  }

  let nextPurgeAt = Date.now() + PURGE_RETRY_MS
  const latest = new Map()

  for (;;) {
    const results = await Promise.all(hostList.map((host) => checkHost(host, expectedVersion)))
    results.forEach((result) => latest.set(result.host.id, result))

    const fresh = results.filter((result) => result.fresh).length
    const now = new Date().toISOString()
    console.log(
      `[${now}] @main 已刷新 ${fresh}/${results.length}：` +
        results
          .map((result) => `${result.host.id}=${result.fresh ? '新' : result.version || result.error}`)
          .join(', ')
    )

    if (fresh === results.length) break
    if (Date.now() >= deadline) break

    if (!args.noPurge && Date.now() >= nextPurgeAt) {
      console.log('🔁 再次尝试 purge（jsDelivr 对分支缓存可能延迟生效）')
      await purgeOnce()
      nextPurgeAt = Date.now() + PURGE_RETRY_MS
    }

    await delay(Math.min(intervalMs, Math.max(0, deadline - Date.now())))
  }

  const results = [...latest.values()]
  const fresh = results.filter((result) => result.fresh)
  const stale = results.filter((result) => !result.fresh)

  console.log('\n=== CDN @main manifest 传播结果 ===')
  for (const result of results) {
    if (result.fresh) {
      console.log(`✅ ${result.host.id} → ${result.version}`)
    } else {
      console.log(
        `⚠️ ${result.host.id} → 未刷新（${result.version || result.error}），期望 ${expectedVersion}`
      )
    }
  }

  const summaryLines = [
    '### CDN manifest 传播',
    '',
    `- 期望版本：\`${expectedVersion}\``,
    `- 等待窗口：${timeoutMinutes} 分钟`,
    `- 已刷新：${fresh.length}/${results.length}`,
    '',
    '| 域名 | 状态 | 当前版本 |',
    '| --- | --- | --- |',
    ...results.map(
      (result) =>
        `| ${result.host.id} | ${result.fresh ? '✅ 已刷新' : '⚠️ 未刷新'} | ${
          result.version || result.error || '-'
        } |`
    )
  ]
  appendSummary(summaryLines)

  if (stale.length) {
    warn(
      `CDN 传播在 ${timeoutMinutes} 分钟内未全部完成：${stale
        .map((result) => result.host.id)
        .join(', ')}。发布本身已成功（不可变 tag 已通过完整性校验），` +
        '客户端会从 origin/raw 等域名兜底；jsDelivr 分支缓存最长 12 小时。'
    )
  } else {
    console.log(`\n✅ 所有域名已在 ${timeoutMinutes} 分钟窗口内指向 ${expectedVersion}`)
  }
}

main().catch((error) => {
  // 任何意外都只告警，避免把"已经发布成功"的 run 标红
  warn(`CDN 传播验证出现异常，但不影响发布结果：${error.message}`)
})
