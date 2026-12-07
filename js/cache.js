/**
 * 分片缓存：优先 IndexedDB；不可用（Node 测试/隐私模式）时退化为内存。
 *
 * key 同时包含 version 与分片名：
 *   <version>::chunk_000.json
 */

const DB_NAME = 'sch_query_cache_v3'
const DB_VERSION = 1
const CHUNK_STORE = 'chunks'
const META_STORE = 'meta'

const memory = {
  chunks: new Map(),
  meta: new Map()
}

let dbPromise = null
let idbUnavailable = typeof indexedDB === 'undefined'

function openDB() {
  if (idbUnavailable) return Promise.resolve(null)
  if (dbPromise) return dbPromise

  dbPromise = new Promise((resolve) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(CHUNK_STORE)) {
        db.createObjectStore(CHUNK_STORE, { keyPath: 'id' })
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: 'k' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => {
      console.warn('[cache] IndexedDB 打开失败，退化为内存缓存', request.error)
      idbUnavailable = true
      resolve(null)
    }
  })
  return dbPromise
}

function idbGet(storeName, key) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        if (!db) return resolve(null)
        const request = db.transaction(storeName, 'readonly').objectStore(storeName).get(key)
        request.onsuccess = () => resolve(request.result || null)
        request.onerror = () => reject(request.error)
      })
  )
}

function idbPut(storeName, value) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        if (!db) return resolve(false)
        const request = db.transaction(storeName, 'readwrite').objectStore(storeName).put(value)
        request.onsuccess = () => resolve(true)
        request.onerror = () => reject(request.error)
      })
  )
}

function idbGetAllKeys(storeName) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        if (!db) return resolve([])
        const request = db.transaction(storeName, 'readonly').objectStore(storeName).getAllKeys()
        request.onsuccess = () => resolve(request.result || [])
        request.onerror = () => reject(request.error)
      })
  )
}

function idbDelete(storeName, key) {
  return openDB().then(
    (db) =>
      new Promise((resolve) => {
        if (!db) return resolve(false)
        const request = db.transaction(storeName, 'readwrite').objectStore(storeName).delete(key)
        request.onsuccess = () => resolve(true)
        request.onerror = () => resolve(false)
      })
  )
}

function chunkKey(version, name) {
  return `${version}::${name}`
}

export async function getChunk(version, name) {
  const key = chunkKey(version, name)
  if (idbUnavailable) return memory.chunks.get(key) || null
  try {
    const row = await idbGet(CHUNK_STORE, key)
    return row ? row.records : null
  } catch (error) {
    console.warn('[cache] 读取分片失败，退化为内存', error)
    idbUnavailable = true
    return memory.chunks.get(key) || null
  }
}

export async function putChunk(version, name, records) {
  const key = chunkKey(version, name)
  memory.chunks.set(key, records)
  if (idbUnavailable) return
  try {
    await idbPut(CHUNK_STORE, { id: key, records })
  } catch (error) {
    console.warn('[cache] 写入分片失败，退化为内存', error)
    idbUnavailable = true
  }
}

export async function getManifest(key) {
  const k = key || 'current'
  if (idbUnavailable) return memory.meta.get(k) || null
  try {
    const row = await idbGet(META_STORE, k)
    return row ? row.value : null
  } catch (error) {
    return memory.meta.get(k) || null
  }
}

export async function putManifest(key, value) {
  const k = key || 'current'
  memory.meta.set(k, value)
  if (idbUnavailable) return
  try {
    await idbPut(META_STORE, { k, value })
  } catch (error) {
    idbUnavailable = true
  }
}

/**
 * 只保留指定版本的分片，避免 cache 无限增长。
 */
export async function pruneVersions(keepVersions) {
  const keep = new Set(keepVersions.filter(Boolean))
  for (const key of Array.from(memory.chunks.keys())) {
    const version = key.split('::')[0]
    if (!keep.has(version)) memory.chunks.delete(key)
  }

  if (idbUnavailable) return
  try {
    const keys = await idbGetAllKeys(CHUNK_STORE)
    await Promise.all(
      keys.map((key) => {
        const version = String(key).split('::')[0]
        return keep.has(version) ? null : idbDelete(CHUNK_STORE, key)
      })
    )
  } catch (error) {
    console.warn('[cache] 清理旧版本失败', error)
  }
}

export async function clearAll() {
  memory.chunks.clear()
  memory.meta.clear()
  if (idbUnavailable) return
  try {
    const keys = await idbGetAllKeys(CHUNK_STORE)
    await Promise.all(keys.map((key) => idbDelete(CHUNK_STORE, key)))
    const metaKeys = await idbGetAllKeys(META_STORE)
    await Promise.all(metaKeys.map((key) => idbDelete(META_STORE, key)))
  } catch (error) {
    console.warn('[cache] 清理缓存失败', error)
  }
}
