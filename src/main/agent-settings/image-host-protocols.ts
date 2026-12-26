/**
 * Signing and endpoint rules for the supported object storage services, plus
 * the redirect-safe transport helper.
 *
 * Every function here is pure except `fetchRedirectSafe`: Main unit tests
 * cover the request plans without any network access.
 */

import { createHash, createHmac } from 'node:crypto'
import type { ImageHostProviderId } from '@shared/agent-settings/image-host'

const encodeRfc3986 = (value: string): string =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  )

const encodeKey = (key: string): string => key.split('/').map(encodeRfc3986).join('/')

const hmac = (algorithm: 'sha1' | 'sha256', secret: string, value: string): Buffer =>
  createHmac(algorithm, secret).update(value).digest()

export interface ImageHostPlanInput {
  provider: ImageHostProviderId
  /** Bucket name. */
  bucket: string
  /** Region such as `ap-chengdu` (COS), `cn-hangzhou` (OSS), `z0` (Kodo). */
  region: string
  /** Object key inside the bucket, already including any configured prefix. */
  key: string
  mimeType: string
  bytes: Buffer
  credentials: Record<string, string>
  /** Fixed point in time; defaults to now. Tests pin this for deterministic signatures. */
  at?: Date
}

export interface ImageHostRequestPlan {
  method: 'PUT'
  url: string
  headers: Record<string, string>
  body: Buffer
}

export interface ImageHostUploadPlan {
  request: ImageHostRequestPlan
  /** Key inside the bucket. */
  key: string
  /** Default URL computed from the bucket/region when no custom domain is set. */
  defaultUrl: string
}

const trimSlashes = (value: string): string => value.replace(/^\/+|\/+$/g, '')

/** Object key for an upload: `<prefix>/<yyyy>/<mm>/<dd>/<name><ext>`. */
export function buildObjectKey(input: {
  prefix: string
  name: string
  extension: string
  at?: Date
}): string {
  const at = input.at ?? new Date()
  const date = `${at.getUTCFullYear()}/${String(at.getUTCMonth() + 1).padStart(2, '0')}/${String(
    at.getUTCDate()
  ).padStart(2, '0')}`
  const prefix = trimSlashes(input.prefix)
  const segments = [`${date}/${input.name}${input.extension}`]
  if (prefix) segments.unshift(prefix)
  return segments.join('/')
}

/** Default public URL of the object for the provider when no custom domain is configured. */
export function defaultPublicUrl(
  provider: ImageHostProviderId,
  bucket: string,
  region: string,
  key: string
): string {
  if (provider === 'tencent-cos')
    return `https://${bucket}.cos.${region}.myqcloud.com/${encodeKey(key)}`
  if (provider === 'aliyun-oss')
    return `https://${bucket}.oss-${region}.aliyuncs.com/${encodeKey(key)}`
  // Qiniu: region is the storage zone id (z0, cn-east-2, …); z0 is the default zone.
  return region && region !== 'z0'
    ? `https://${bucket}.${region}.qiniucdn.com/${encodeKey(key)}`
    : `https://${bucket}.qiniucdn.com/${encodeKey(key)}`
}

function tencentPlan(input: ImageHostPlanInput): ImageHostUploadPlan {
  const { bucket, region, key, bytes, credentials } = input
  const secretId = credentials.secretId
  const secretKey = credentials.secretKey
  if (!secretId || !secretKey) throw new Error('Tencent COS requires a SecretId and SecretKey.')
  const host = `${bucket}.cos.${region}.myqcloud.com`
  const path = `/${encodeKey(key)}`
  const at = input.at ?? new Date()
  const now = Math.floor(at.getTime() / 1000)
  const keyTime = `${now - 60};${now + 3600}`
  const signKey = hmac('sha1', secretKey, keyTime).toString('hex')
  // COS request headers are lower-cased and sorted; the object key is signed raw.
  const signedHeaders: Record<string, string> = {
    'content-type': input.mimeType,
    host
  }
  const headerList = Object.keys(signedHeaders).sort()
  const headerString = headerList
    .map((name) => `${name}=${encodeRfc3986(signedHeaders[name])}`)
    .join('&')
  const httpString = `put\n${path}\n\n${headerString}\n`
  const stringToSign = `sha1\n${keyTime}\n${createHash('sha1').update(httpString).digest('hex')}\n`
  const signature = hmac('sha1', signKey, stringToSign).toString('hex')
  const authorization = [
    'q-sign-algorithm=sha1',
    `q-ak=${secretId}`,
    `q-sign-time=${keyTime}`,
    `q-key-time=${keyTime}`,
    `q-header-list=${headerList.join(';')}`,
    'q-url-param-list=',
    `q-signature=${signature}`
  ].join('&')
  return {
    request: {
      method: 'PUT',
      url: `https://${host}${path}`,
      headers: {
        'Content-Type': input.mimeType,
        Authorization: authorization
      },
      body: bytes
    },
    key,
    defaultUrl: defaultPublicUrl('tencent-cos', bucket, region, key)
  }
}

function aliyunPlan(input: ImageHostPlanInput): ImageHostUploadPlan {
  const { bucket, region, key, bytes, credentials, mimeType } = input
  const accessKeyId = credentials.accessKeyId
  const accessKeySecret = credentials.accessKeySecret
  if (!accessKeyId || !accessKeySecret)
    throw new Error('Alibaba Cloud OSS requires an AccessKey ID and AccessKey Secret.')
  const host = `${bucket}.oss-${region}.aliyuncs.com`
  const path = `/${encodeKey(key)}`
  const at = input.at ?? new Date()
  // OSS Header Signature V1 signs the RFC 1123 GMT date and the x-oss-* headers.
  const date = at.toUTCString()
  const contentMd5 = createHash('md5').update(bytes).digest('base64')
  const stringToSign = `PUT\n${contentMd5}\n${mimeType}\n${date}\n/${bucket}/${key}`
  const signature = hmac('sha256', accessKeySecret, stringToSign).toString('base64')
  const authorization = `OSS ${accessKeyId}:${signature}`
  return {
    request: {
      method: 'PUT',
      url: `https://${host}${path}`,
      headers: {
        'Content-Type': mimeType,
        'Content-MD5': contentMd5,
        Date: date,
        Authorization: authorization
      },
      body: bytes
    },
    key,
    defaultUrl: defaultPublicUrl('aliyun-oss', bucket, region, key)
  }
}

/** Qiniu upload token: `<accessKey>:<sign(accessKey:encodedPolicy)>:<encodedPolicy>`. */
export function qiniuUploadToken(
  accessKey: string,
  secretKey: string,
  policy: { scope: string; deadline: number }
): string {
  const encodedPolicy = Buffer.from(JSON.stringify(policy)).toString('base64url')
  const data = `${accessKey}:${encodedPolicy}`
  const signature = hmac('sha1', secretKey, data).toString('base64url')
  return `${accessKey}:${signature}:${encodedPolicy}`
}

function qiniuPlan(input: ImageHostPlanInput): ImageHostUploadPlan {
  const { bucket, key, bytes, credentials, mimeType } = input
  const accessKey = credentials.accessKey
  const secretKey = credentials.secretKeyQiniu
  if (!accessKey || !secretKey) throw new Error('Qiniu Kodo requires an Access Key and Secret Key.')
  const at = input.at ?? new Date()
  const deadline = Math.floor(at.getTime() / 1000) + 3600
  // The whole object is sent in one PUT, so the policy scopes it to this single key.
  const token = qiniuUploadToken(accessKey, secretKey, { scope: `${bucket}:${key}`, deadline })
  const path = `/${encodeKey(key)}`
  return {
    request: {
      method: 'PUT',
      url: `https://${bucket}.qiniup.com${path}`,
      headers: {
        'Content-Type': mimeType,
        Authorization: `UpToken ${token}`
      },
      body: bytes
    },
    key,
    defaultUrl: defaultPublicUrl('qiniu-kodo', bucket, input.region, key)
  }
}

/** Build the signed upload request for the configured provider. */
export function planImageHostUpload(input: ImageHostPlanInput): ImageHostUploadPlan {
  switch (input.provider) {
    case 'tencent-cos':
      return tencentPlan(input)
    case 'aliyun-oss':
      return aliyunPlan(input)
    case 'qiniu-kodo':
      return qiniuPlan(input)
    default:
      throw new Error(`Unsupported image host provider: ${String(input.provider)}`)
  }
}

/** Public URL of an uploaded object: the custom domain wins when configured. */
export function publicUrlFor(
  provider: ImageHostProviderId,
  bucket: string,
  region: string,
  key: string,
  publicDomain: string
): string {
  const domain = publicDomain.trim().replace(/\/+$/, '')
  if (domain) return `${domain}/${encodeKey(key)}`
  return defaultPublicUrl(provider, bucket, region, key)
}

export interface RedirectSafeFetch {
  (url: string, init: RequestInit): Promise<Response>
}

const MAX_REDIRECTS = 3
const ALLOWED_REDIRECT_HOSTS = /(^|\.)(myqcloud\.com|aliyuncs\.com|qiniup\.com|qiniucdn\.com)$/i

/**
 * Send a signed upload request without leaking the signature to another host.
 * `fetch` is injected so unit tests never touch the network.
 */
export async function fetchRedirectSafe(
  fetchImpl: RedirectSafeFetch,
  url: string,
  init: RequestInit
): Promise<Response> {
  let current = url
  for (let attempt = 0; attempt <= MAX_REDIRECTS; attempt++) {
    const response = await fetchImpl(current, { ...init, redirect: 'manual' })
    if (response.status < 300 || response.status >= 400) return response
    const location = response.headers.get('location')
    if (!location) return response
    const target = new URL(location, current)
    if (target.protocol !== 'https:' || !ALLOWED_REDIRECT_HOSTS.test(target.hostname))
      throw new Error('The storage service redirected the upload to an unexpected host.')
    current = target.href
  }
  throw new Error('The storage service redirected the upload too many times.')
}
