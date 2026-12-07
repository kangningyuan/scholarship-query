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
  { id: 'origin', type: 'origin', base: '', priority: 0, wave: 0, bootstrap: true, enabled: true },

  // 第 0 波：jsDelivr 主流边缘
  { id: 'fastly', type: 'jsdelivr', base: 'https://fastly.jsdelivr.net/gh/shuping1939/scholarship-query', priority: 1, wave: 0, bootstrap: true, enabled: true },
  { id: 'testingcf', type: 'jsdelivr', base: 'https://testingcf.jsdelivr.net/gh/shuping1939/scholarship-query', priority: 2, wave: 0, bootstrap: true, enabled: true },

  // 第 1 波：国内镜像 + 已验证 CORS 的 raw 前缀代理
  { id: 'jsdmirror', type: 'jsdelivr', base: 'https://cdn.jsdmirror.com/gh/shuping1939/scholarship-query', priority: 3, wave: 1, bootstrap: true, enabled: true },
  { id: 'ghproxy', type: 'rawproxy', base: 'https://gh-proxy.com/https://raw.githubusercontent.com/shuping1939/scholarship-query', priority: 4, wave: 1, bootstrap: true, enabled: true },
  { id: 'v6ghproxy', type: 'rawproxy', base: 'https://v6.gh-proxy.org/https://raw.githubusercontent.com/shuping1939/scholarship-query', priority: 5, wave: 1, bootstrap: true, enabled: true },
  { id: 'hkghproxy', type: 'rawproxy', base: 'https://hk.gh-proxy.org/https://raw.githubusercontent.com/shuping1939/scholarship-query', priority: 6, wave: 1, bootstrap: true, enabled: true },

  // 第 2 波：其它 jsDelivr 边缘 / 官方 raw / ghfast
  { id: 'gcore', type: 'jsdelivr', base: 'https://gcore.jsdelivr.net/gh/shuping1939/scholarship-query', priority: 7, wave: 2, bootstrap: true, enabled: true },
  { id: 'raw', type: 'raw', base: 'https://raw.githubusercontent.com/shuping1939/scholarship-query', priority: 8, wave: 2, bootstrap: true, enabled: true },
  { id: 'cdnjsdelivr', type: 'jsdelivr', base: 'https://cdn.jsdelivr.net/gh/shuping1939/scholarship-query', priority: 9, wave: 2, bootstrap: true, enabled: true },

  // 第 3 波：扩展 CDN，仅分片兜底（CORS 未验证的代理不放进 Web 池）
  { id: 'corsisteed', type: 'rawproxy', base: 'https://cors.isteed.cc/https://raw.githubusercontent.com/shuping1939/scholarship-query', priority: 11, wave: 3, bootstrap: false, enabled: true },
  { id: 'githack', type: 'raw', base: 'https://rawcdn.githack.com/shuping1939/scholarship-query', priority: 12, wave: 3, bootstrap: false, enabled: true },
  { id: 'statically', type: 'raw', base: 'https://cdn.statically.io/gh/shuping1939/scholarship-query', priority: 13, wave: 3, bootstrap: false, enabled: true }
]

export const DISCOVERY = {
  jsdelivrApi:
    'https://data.jsdelivr.com/v1/packages/gh/shuping1939/scholarship-query@main?structure=flat',
  githubApi:
    'https://api.github.com/repos/shuping1939/scholarship-query/contents/data_v2?ref=main'
}
