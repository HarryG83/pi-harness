/**
 * Image-host uploads for media requests and chat attachments.
 *
 * The image host is a Settings feature: when its single switch is on, every
 * image a request carries is stored first so the request can point at a public
 * URL instead of re-sending base64. When the switch is off (or hosting is
 * absent) the callers keep their original base64 payload.
 */

import type { ImageUploadResult } from '@shared/agent-settings/image-host'
import { ImageHostService, type ReferenceImageUploader } from './image-host-service'
export type { ReferenceImageUploader } from './image-host-service'
import { loadPiCodingAgent } from '../agent/pi-sdk'
import { log } from '../services/logger'
import {
  collectImageDataUrls,
  imageDataUrlKey,
  replaceHostedImageDataUrls
} from '../../../resources/desktop-extension/image-host.mjs'
export { replaceHostedImageDataUrls }

export interface ReferenceImageUpload {
  base64: string
  mimeType: string
  /** Original file name when there is one; only its stem is used. */
  name?: string
}

export interface HostedImageEntry {
  /** Matches the outgoing image data URL; see `imageDataUrlKey`. */
  key: string
  url: string
}

export interface PromptImageResizeOptions {
  autoResizeImages?: boolean
  resizeOptions?: {
    maxWidth?: number
    maxHeight?: number
    maxBytes?: number
    jpegQuality?: number
  }
}

/**
 * The shared host service is injected by Main. Direct callers that do not
 * inject one read the default userData store, but an environment without an
 * Electron app simply means "no image host".
 */
function defaultUploader(): ReferenceImageUploader | null {
  try {
    return new ImageHostService()
  } catch {
    return null
  }
}

/** Resolve the uploader when hosting is switched on; null when it is off. */
async function enabledUploader(
  uploader: ReferenceImageUploader | null | undefined
): Promise<ReferenceImageUploader | null> {
  const explicit = uploader !== undefined && uploader !== null
  const host = uploader ?? defaultUploader()
  if (!host) return null
  if (typeof host.settings === 'function') {
    let enabled: boolean
    try {
      enabled = (await host.settings()).enabled === true
    } catch (error) {
      if (explicit) throw error
      return null
    }
    if (!enabled) return null
  }
  return host
}

/** File name stem without extension, safe as an object-name segment. */
export function referenceImageName(fileName: string | undefined, fallback: string): string {
  const base = (fileName ?? '').replace(/^.*[\\/]/, '')
  const stem = base.replace(/\.(?:png|jpe?g|webp|gif|avif)$/i, '').trim()
  return stem.slice(0, 80) || fallback
}

/**
 * Upload each reference image when hosting is enabled. Returns the hosted URLs
 * aligned with `images`, or null when hosting is off so callers keep base64.
 * An upload failure is an error when hosting is enabled: silently skipping the
 * upload would ignore the user's setting and bill a provider for a request the
 * user did not configure.
 */
export async function uploadReferenceImages(
  uploader: ReferenceImageUploader | null | undefined,
  images: ReferenceImageUpload[]
): Promise<string[] | null> {
  if (!images.length) return null
  const host = await enabledUploader(uploader)
  if (!host) return null
  const urls: string[] = []
  for (let index = 0; index < images.length; index += 1) {
    const image = images[index]!
    const result: ImageUploadResult = await host.upload({
      base64: image.base64,
      mimeType: image.mimeType,
      name: referenceImageName(image.name, `reference-${index + 1}`)
    })
    urls.push(result.url)
    log.media?.info?.('reference image uploaded', {
      index,
      bytes: result.bytes,
      url: result.url
    })
  }
  return urls
}

/**
 * Upload images and return hash-keyed hosted URLs for rewriting an outgoing
 * provider payload. Null means hosting is off.
 */
export async function hostedImageEntries(
  uploader: ReferenceImageUploader | null | undefined,
  images: ReferenceImageUpload[]
): Promise<HostedImageEntry[] | null> {
  const urls = await uploadReferenceImages(uploader, images)
  if (!urls) return null
  return images.map((image, index) => ({
    key: imageDataUrlKey(image.mimeType, image.base64),
    url: urls[index]!
  }))
}

/** Single-reference convenience; null means hosting is disabled. */
export async function uploadReferenceImage(
  uploader: ReferenceImageUploader | null | undefined,
  image: ReferenceImageUpload
): Promise<string | null> {
  const urls = await uploadReferenceImages(uploader, [image])
  return urls?.[0] ?? null
}

/** Canonical MIME type Pi keeps for inline images; null means Pi converts it to PNG. */
export function promptImageMimeType(mimeType: string): string | null {
  switch (mimeType.split(';')[0]?.trim().toLowerCase()) {
    case 'image/png':
      return 'image/png'
    case 'image/jpeg':
    case 'image/jpg':
      return 'image/jpeg'
    case 'image/gif':
      return 'image/gif'
    case 'image/webp':
      return 'image/webp'
    default:
      return null
  }
}

/**
 * Mirror Pi's prompt-image normalization so the uploaded bytes are exactly the
 * bytes Pi later sends: photos over 2000 px (or 4.5 MB base64) are resized and
 * re-encoded before the provider request is built, so hashing the original
 * bytes would never match the outgoing data URL.
 */
export async function normalizePromptImage(
  image: ReferenceImageUpload,
  options: PromptImageResizeOptions = {}
): Promise<{ data: string; mimeType: string } | null> {
  const mimeType = promptImageMimeType(image.mimeType)
  if (!mimeType) return null
  const bytes = Buffer.from(image.base64, 'base64')
  if (!bytes.byteLength) return null
  if (options.autoResizeImages === false)
    return { data: bytes.toString('base64'), mimeType }
  let resizeImage: typeof import('@earendil-works/pi-coding-agent').resizeImage | undefined
  try {
    resizeImage = (await loadPiCodingAgent())?.resizeImage
  } catch {
    resizeImage = undefined
  }
  // Tests and stripped environments may not load the Pi SDK image tools.
  if (typeof resizeImage !== 'function')
    return { data: bytes.toString('base64'), mimeType }
  const resized = await resizeImage(bytes, mimeType, options.resizeOptions)
  if (!resized) return null
  return { data: resized.data, mimeType: resized.mimeType }
}

/**
 * Upload the normalized form of each attached prompt image and return entries
 * keyed by the data URL Pi will actually send. Null means hosting is off.
 */
export async function hostedPromptImageEntries(
  uploader: ReferenceImageUploader | null | undefined,
  images: ReferenceImageUpload[],
  options: PromptImageResizeOptions = {}
): Promise<HostedImageEntry[] | null> {
  if (!images.length) return null
  const host = await enabledUploader(uploader)
  if (!host) return null
  const entries: HostedImageEntry[] = []
  for (let index = 0; index < images.length; index += 1) {
    const image = images[index]!
    const normalized = await normalizePromptImage(image, options)
    // Pi omits images it cannot normalize; there will be no outgoing data URL.
    if (!normalized) continue
    const result = await host.upload({
      base64: normalized.data,
      mimeType: normalized.mimeType,
      name: referenceImageName(image.name, `image-${index + 1}`)
    })
    entries.push({
      key: imageDataUrlKey(normalized.mimeType, normalized.data),
      url: result.url
    })
    log.media?.info?.('reference image uploaded', {
      index,
      bytes: result.bytes,
      url: result.url
    })
  }
  return entries
}

/**
 * Rewrite a provider payload for chat requests: any image data URL without a
 * hosted URL yet (resized/normalized images, or history from an earlier app
 * run) is uploaded as-is first, so the provider always receives the hosted
 * URL instead of base64. Upload failures propagate to the caller.
 */
export async function hostMissingPayloadImages(
  payload: unknown,
  hostedByKey: Map<string, string>,
  uploader: ReferenceImageUploader | null | undefined
): Promise<unknown> {
  const missing = collectImageDataUrls(payload).filter((entry) => !hostedByKey.has(entry.key))
  if (missing.length && uploader) {
    const enabled =
      typeof uploader.settings === 'function'
        ? (await uploader.settings()).enabled === true
        : true
    if (enabled) {
      for (let index = 0; index < missing.length; index += 1) {
        const entry = missing[index]!
        const result = await uploader.upload({
          base64: entry.data,
          mimeType: entry.mimeType,
          name: `image-${entry.key.slice(0, 12)}`
        })
        hostedByKey.set(entry.key, result.url)
        log.media?.info?.('reference image uploaded', {
          index,
          bytes: result.bytes,
          url: result.url
        })
      }
    }
  }
  return hostedByKey.size ? replaceHostedImageDataUrls(payload, hostedByKey) : payload
}
