import { loadAll } from './dataLoader.js'
import { MAX_RENDER_RESULTS } from './config.js'

const DEBOUNCE_TIME = 400

let allData = []
let isLoading = false
let lastKeyword = ''
let loadError = null
let degradedTip = ''
let manifestVersion = ''

const elements = {
  input: document.getElementById('searchInput'),
  loading: document.getElementById('loading'),
  results: document.getElementById('results'),
  stats: document.getElementById('stats'),
  errorBox: document.getElementById('errorBox'),
  errorText: document.getElementById('errorText'),
  retryBtn: document.getElementById('retryBtn'),
  updateStatus: document.querySelector('.update-status')
}

const ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

function escapeHTML(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (char) => ESCAPE_MAP[char])
}

function setLoadingVisible(visible) {
  if (elements.loading) elements.loading.style.display = visible ? 'block' : 'none'
}

function updateProgress(progress) {
  if (!elements.loading || !progress) return
  elements.loading.textContent = `数据加载中... ${progress.loaded}/${progress.total}`
}

function showError(error) {
  loadError = error
  setLoadingVisible(false)
  if (elements.errorBox) elements.errorBox.hidden = false
  if (elements.errorText) {
    const detail = error && error.message ? `（${error.message}）` : ''
    elements.errorText.textContent = `⚠️ 数据加载失败${detail}`
  }
  if (elements.results) elements.results.innerHTML = ''
  if (elements.stats) elements.stats.textContent = ''
}

function hideError() {
  loadError = null
  if (elements.errorBox) elements.errorBox.hidden = true
}

function updateDataTime(manifest) {
  if (!elements.updateStatus || !manifest) return
  const stamp = manifest.generatedAt || ''
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(stamp)
  if (match) elements.updateStatus.textContent = `数据更新截止:${match[1]}年${match[2]}月`
}

async function initialize() {
  if (isLoading) return
  isLoading = true
  hideError()
  degradedTip = ''
  setLoadingVisible(true)
  if (elements.loading) elements.loading.textContent = '数据加载中...'
  if (elements.stats) elements.stats.textContent = ''

  try {
    const result = await loadAll({ onProgress: updateProgress })
    allData = result.records || []
    manifestVersion = result.version || ''
    if (result.degraded) {
      degradedTip = `网络异常，已使用本地缓存数据（版本 ${manifestVersion}）`
    }
    updateDataTime(result.manifest)
  } catch (error) {
    console.error('[load] 数据加载失败', error)
    allData = []
    showError(error)
  } finally {
    isLoading = false
    setLoadingVisible(false)
  }

  if (allData.length) {
    if (elements.input) elements.input.focus()
    if (lastKeyword) displayResults(search(lastKeyword))
    else updateStats(0)
  }
}

function search(keyword) {
  const cleanKeyword = String(keyword || '').trim().toLowerCase()
  if (!cleanKeyword || !allData.length) return []

  const results = []
  for (const item of allData) {
    if (!item || typeof item !== 'object') continue

    const baseId = String(item.base_id || '')
    const name = String(item.name || '').toLowerCase()
    const pinyin = String(item.pinyin || '')

    if (
      baseId.indexOf(cleanKeyword) === 0 ||
      name.indexOf(cleanKeyword) !== -1 ||
      pinyin.indexOf(cleanKeyword) !== -1
    ) {
      results.push(item)
    }
  }
  return results
}

function displayResults(results) {
  const visible = results.slice(0, MAX_RENDER_RESULTS)

  if (elements.results) {
    if (!visible.length) {
      elements.results.innerHTML = lastKeyword
        ? '<div class="empty-tip">没有找到匹配的记录，请尝试更精确的关键词</div>'
        : ''
    } else {
      elements.results.innerHTML = visible
        .map(
          (item) => `
        <div class="result-card">
          <h3>${escapeHTML(item.name)} <span class="id-tag">${escapeHTML(item.full_id)}</span></h3>
          <p>🧬叔蘋学号：${escapeHTML(item.base_id || '----')}</p>
          <p>📆首次获奖：${escapeHTML(item.year || '----')}年 | 期数：${escapeHTML(item.period || '----')}</p>
        </div>`
        )
        .join('')
    }
  }

  updateStats(results.length, results.length > visible.length)
}

function updateStats(resultCount, truncated) {
  if (!elements.stats) return
  const suffix = truncated
    ? `（仅展示前 ${MAX_RENDER_RESULTS} 条，请输入更精确的关键词）`
    : ''
  const tip = degradedTip ? `<div class="degraded-tip">${escapeHTML(degradedTip)}</div>` : ''
  elements.stats.innerHTML = `${tip}努力查找中...根据输入查找到 ${resultCount || 0} 条结果${suffix}`
}

let debounceTimer = null
if (elements.input) {
  elements.input.addEventListener('input', (event) => {
    clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      if (loadError) return
      lastKeyword = event.target.value
      displayResults(search(lastKeyword))
    }, DEBOUNCE_TIME)
  })
}

if (elements.retryBtn) {
  elements.retryBtn.addEventListener('click', () => {
    if (!isLoading) initialize()
  })
}

window.addEventListener('online', () => {
  if (loadError && !isLoading) initialize()
})

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && loadError && !isLoading) initialize()
})

initialize()
