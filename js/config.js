/**
 * Web 端数据访问配置
 *
 * 域名列表写死在源码里，避免"先要读 hosts.json，又必须先能访问 CDN"的循环。
 * 顺序只是初始优先级，运行时由健康度和实测延迟接管。
 */

export const DATA_DIR = 'data_v2'
export const MANIFEST_PATH = DATA_DIR + '/manifest.json'

export const MANIFEST_TTL = 5 * 60 * 1000 // 5 分钟内直接用缓存 manifest
export const REQUEST_TIMEOUT = 8000
export const TOTAL_BUDGET = 20000
export const CONCURRENCY = 4
export const HEDGE_DELAY = 400 // 单请求超过该时间后向次优域名发对冲请求
export const MAX_ATTEMPTS = 3
export const MAX_RENDER_RESULTS = 100

export const HOSTS = [
  // Web 端独有：站点自身通常最快，且不依赖外部 CDN
  { id: 'origin', type: 'origin', base: '', priority: 0, wave: 0, enabled: true },

  { id: 'fastly', type: 'jsdelivr', base: 'https://fastly.jsdelivr.net/gh/shuping1939/scholarship-query', priority: 1, wave: 0, enabled: true },
  { id: 'testingcf', type: 'jsdelivr', base: 'https://testingcf.jsdelivr.net/gh/shuping1939/scholarship-query', priority: 2, wave: 0, enabled: true },
  { id: 'jsdmirror', type: 'jsdelivr', base: 'https://cdn.jsdmirror.com/gh/shuping1939/scholarship-query', priority: 3, wave: 1, enabled: true },
  { id: 'ghproxy', type: 'rawproxy', base: 'https://gh-proxy.com/https://raw.githubusercontent.com/shuping1939/scholarship-query', priority: 4, wave: 1, enabled: true },
  { id: 'gcore', type: 'jsdelivr', base: 'https://gcore.jsdelivr.net/gh/shuping1939/scholarship-query', priority: 5, wave: 2, enabled: true },
  { id: 'raw', type: 'raw', base: 'https://raw.githubusercontent.com/shuping1939/scholarship-query', priority: 6, wave: 2, enabled: true },
  { id: 'cdnjsdelivr', type: 'jsdelivr', base: 'https://cdn.jsdelivr.net/gh/shuping1939/scholarship-query', priority: 7, wave: 2, enabled: true }
]

export const DISCOVERY = {
  jsdelivrApi:
    'https://data.jsdelivr.com/v1/packages/gh/shuping1939/scholarship-query@main?structure=flat',
  githubApi:
    'https://api.github.com/repos/shuping1939/scholarship-query/contents/data_v2?ref=main'
}
