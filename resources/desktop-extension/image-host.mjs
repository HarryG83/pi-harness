import { createHash } from 'node:crypto'

/** Key shared by Main and the Pi extension to match an attached image across both processes. */
export function imageDataUrlKey(mimeType, data) {
  return createHash('sha256').update(`data:${mimeType};base64,${data}`).digest('hex')
}

/** Parse a base64 image data URL; null for any other value. */
export function parseImageDataUrl(value) {
  if (typeof value !== 'string' || !value.startsWith('data:image/')) return null
  const comma = value.indexOf(',')
  if (comma === -1) return null
  const header = value.slice(5, comma)
  const semi = header.indexOf(';')
  const mimeType = (semi === -1 ? header : header.slice(0, semi)).trim()
  if (!mimeType || !mimeType.toLowerCase().startsWith('image/')) return null
  if (
    semi !== -1 &&
    !header
      .slice(semi + 1)
      .split(';')
      .some((part) => part.trim().toLowerCase() === 'base64')
  )
    return null
  const data = value.slice(comma + 1)
  if (!data) return null
  return { mimeType, data }
}

/**
 * Collect the unique image data URLs a provider payload carries, keyed the
 * same way `imageDataUrlKey` keys uploaded images.
 */
export function collectImageDataUrls(payload) {
  const found = new Map()
  const visit = (value) => {
    if (typeof value === 'string') {
      const parsed = parseImageDataUrl(value)
      if (!parsed) return
      const key = createHash('sha256').update(value).digest('hex')
      if (!found.has(key)) found.set(key, { key, ...parsed })
      return
    }
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry)
      return
    }
    if (!value || typeof value !== 'object') return
    for (const entry of Object.values(value)) visit(entry)
  }
  visit(payload)
  return [...found.values()]
}

/** Replace image data URLs in an outgoing provider payload with hosted URLs. */
export function replaceHostedImageDataUrls(payload, hostedByKey) {
  if (typeof payload === 'string') {
    if (!payload.startsWith('data:image/')) return payload
    const key = createHash('sha256').update(payload).digest('hex')
    return hostedByKey.get(key) ?? payload
  }
  if (Array.isArray(payload)) {
    let changed = false
    const next = payload.map((entry) => {
      const replaced = replaceHostedImageDataUrls(entry, hostedByKey)
      if (replaced !== entry) changed = true
      return replaced
    })
    return changed ? next : payload
  }
  if (!payload || typeof payload !== 'object') return payload
  let changed = false
  const next = {}
  for (const [key, value] of Object.entries(payload)) {
    const replaced = replaceHostedImageDataUrls(value, hostedByKey)
    if (replaced !== value) changed = true
    next[key] = replaced
  }
  return changed ? next : payload
}
