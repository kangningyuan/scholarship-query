/**
 * 分片完整性校验：记录数 + UTF-8 字节数 + SHA-256。
 * 这是"不同 CDN 的分片可以安全合并"的前提。
 */

export function utf8Length(text) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length

  let bytes = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4
      i += 1
    } else bytes += 3
  }
  return bytes
}

function bytesToBase64(bytes) {
  let binary = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK))
  }
  if (typeof btoa === 'function') return btoa(binary)
  // Node 环境兜底
  return Buffer.from(bytes).toString('base64')
}

export async function sha256Base64(text) {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error('当前环境不支持 SHA-256（需要 HTTPS）')
  }
  const bytes = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return bytesToBase64(new Uint8Array(digest))
}

/**
 * @param {Array} records 解析后的分片
 * @param {string} rawText 原始响应文本
 * @param {{records?:number,size?:number,sha256?:string}} meta manifest 中的分片描述
 * @returns {Promise<{ok:boolean, reason?:string}>}
 */
export async function verifyChunk(records, rawText, meta) {
  if (!Array.isArray(records)) return { ok: false, reason: '响应不是数组' }

  if (meta.records != null && records.length !== meta.records) {
    return { ok: false, reason: `记录数不符：期望 ${meta.records}，实际 ${records.length}` }
  }

  if (meta.size != null) {
    const actual = utf8Length(rawText)
    if (actual !== meta.size) {
      return { ok: false, reason: `字节数不符：期望 ${meta.size}，实际 ${actual}` }
    }
  }

  if (meta.sha256) {
    let actual
    try {
      actual = await sha256Base64(rawText)
    } catch (error) {
      // 浏览器不在安全上下文时无法算 SHA-256：退化为长度/条数校验
      console.warn('[integrity] SHA-256 不可用，已跳过哈希校验', error)
      return { ok: true }
    }
    if (actual !== meta.sha256) {
      return { ok: false, reason: 'SHA-256 不符' }
    }
  }

  return { ok: true }
}
