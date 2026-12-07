/**
 * localStorage 的安全封装：不可用（隐私模式/Node 测试）时退化为内存。
 */

const memory = new Map()

function hasLocalStorage() {
  try {
    return typeof localStorage !== 'undefined' && localStorage !== null
  } catch (error) {
    return false
  }
}

export function readJSON(key, fallback) {
  try {
    const raw = hasLocalStorage() ? localStorage.getItem(key) : memory.get(key)
    if (raw === null || raw === undefined) return fallback
    return JSON.parse(raw)
  } catch (error) {
    return fallback
  }
}

export function writeJSON(key, value) {
  const raw = JSON.stringify(value)
  try {
    if (hasLocalStorage()) localStorage.setItem(key, raw)
    else memory.set(key, raw)
  } catch (error) {
    // 超配额/隐私模式：只影响缓存，不影响功能
    memory.set(key, raw)
  }
}

export function remove(key) {
  try {
    if (hasLocalStorage()) localStorage.removeItem(key)
  } catch (error) {
    // ignore
  }
  memory.delete(key)
}

export function clearAll() {
  try {
    if (hasLocalStorage()) localStorage.clear()
  } catch (error) {
    // ignore
  }
  memory.clear()
}
