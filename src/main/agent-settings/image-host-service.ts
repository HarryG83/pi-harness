import { app } from 'electron'
import path from 'node:path'
import {
  IMAGE_HOST_PROVIDERS,
  imageHostProvider,
  imageHostProviderIdSchema,
  imageHostSaveSchema,
  type ImageHostCredentialField,
  type ImageHostProviderId,
  type ImageHostSaveInput,
  type ImageHostSettings,
  type ImageUploadRequest,
  type ImageUploadResult
} from '@shared/agent-settings/image-host'
import { JsonStore } from '../services/storage'
import { ConfigError, ValidationError } from '../services/errors'
import { log } from '../services/logger'
import { systemFetch } from '../services/system-fetch'
import {
  imageFileExtension,
  normalizeImageMimeType,
  sniffImageMimeType
} from '../services/media/image-mime'
import {
  buildObjectKey,
  fetchRedirectSafe,
  planImageHostUpload,
  publicUrlFor
} from './image-host-protocols'

/** Shape of userData/image-host.json, including the credentials of the current provider. */
export interface StoredImageHost {
  /** Whether image hosting is enabled. */
  enabled?: boolean
  provider?: string
  bucket?: string
  region?: string
  pathPrefix?: string
  publicDomain?: string
  /**
   * Credentials of the current provider (SecretId / SecretKey / AccessKey ID /
   * AccessKey Secret / Access Key / Secret Key). Stored in this file in plain
   * text, like every other value in the app's own settings stores.
   */
  credentials?: Partial<Record<ImageHostCredentialField, string>>
}

export const DEFAULT_IMAGE_HOST: StoredImageHost = { enabled: false, provider: 'tencent-cos' }

/** What media services need from the image host: read the switch and upload. */
export interface ReferenceImageUploader {
  settings?(): Promise<ImageHostSettings>
  upload(input: ImageUploadRequest): Promise<ImageUploadResult>
}

const MAX_UPLOAD_BYTES = 64 * 1024 * 1024
const UPLOAD_TIMEOUT_MS = 60_000

/** Credential fields that hold a secret rather than a public id. */
const SECRET_FIELDS = ['secretKey', 'accessKeySecret', 'secretKeyQiniu'] as const
/** Credential fields that are public ids. */
const PUBLIC_FIELDS = ['secretId', 'accessKeyId', 'accessKey'] as const
/** Every credential field a provider may store. */
const CREDENTIAL_FIELDS = [...PUBLIC_FIELDS, ...SECRET_FIELDS] as const

export class ImageHostService {
  constructor(
    private readonly store: JsonStore<StoredImageHost> = new JsonStore(
      path.join(app.getPath('userData'), 'image-host.json'),
      DEFAULT_IMAGE_HOST
    ),
    private readonly fetchImpl: typeof systemFetch = systemFetch
  ) {}

  private providerOf(stored: StoredImageHost): ImageHostProviderId {
    return imageHostProviderIdSchema.catch('tencent-cos').parse(stored.provider)
  }

  private async settingsFrom(stored: StoredImageHost): Promise<ImageHostSettings> {
    const provider = this.providerOf(stored)
    const credentials = stored.credentials ?? {}
    // Only the current provider's fields are reportable; stale ids for another
    // provider are never treated as credentials of this one.
    const allowed = new Set<ImageHostCredentialField>(imageHostProvider(provider).fields.map((f) => f.id))
    const hasCredentials: ImageHostSettings['hasCredentials'] = {}
    const values: NonNullable<ImageHostSettings['values']> = {}
    for (const field of CREDENTIAL_FIELDS) {
      if (!allowed.has(field) || !credentials[field]) continue
      hasCredentials[field] = true
      values[field] = credentials[field]
    }
    return {
      enabled: stored.enabled === true,
      provider,
      bucket: stored.bucket ?? '',
      region: stored.region ?? '',
      pathPrefix: stored.pathPrefix ?? '',
      publicDomain: stored.publicDomain ?? '',
      hasCredentials,
      values
    }
  }

  async settings(): Promise<ImageHostSettings> {
    return this.settingsFrom(await this.store.read())
  }

  async save(input: ImageHostSaveInput): Promise<ImageHostSettings> {
    const parsed = imageHostSaveSchema.parse(input)
    const provider = imageHostProvider(parsed.provider)
    const allowed = new Set<ImageHostCredentialField>(provider.fields.map((field) => field.id))
    const clear = new Set<ImageHostCredentialField>(parsed.clear ?? [])
    for (const field of [...Object.keys(parsed.credentials ?? {}), ...clear] as ImageHostCredentialField[]) {
      if (!allowed.has(field)) throw new ValidationError(`Unknown credential field for ${provider.id}`)
      if (clear.has(field) && parsed.credentials?.[field])
        throw new ValidationError('Choose a new credential value or clear the saved one.')
    }

    const current = await this.store.read()
    const previousProvider = this.providerOf(current)
    const switching = previousProvider !== parsed.provider
    // Never carry another provider's credentials into the newly selected one.
    const credentials: StoredImageHost['credentials'] = switching
      ? {}
      : { ...(current.credentials ?? {}) }
    for (const field of CREDENTIAL_FIELDS) {
      if (!allowed.has(field)) {
        delete credentials[field]
        continue
      }
      const value = parsed.credentials?.[field]
      if (value) credentials[field] = value
      else if (clear.has(field)) delete credentials[field]
    }

    const next: StoredImageHost = {
      enabled: parsed.enabled,
      provider: parsed.provider,
      bucket: parsed.bucket,
      region: parsed.region ?? '',
      pathPrefix: parsed.pathPrefix ?? '',
      publicDomain: parsed.publicDomain ?? '',
      ...(Object.keys(credentials).length ? { credentials } : {})
    }
    const stored = await this.settingsFrom(next)
    if (parsed.enabled) {
      if (!next.bucket) throw new ValidationError('Enter the bucket name before enabling image hosting.')
      if (provider.id !== 'qiniu-kodo' && !next.region)
        throw new ValidationError('Enter the region before enabling image hosting.')
      for (const field of provider.fields) {
        if (!stored.hasCredentials[field.id])
          throw new ValidationError('Complete the credentials before enabling image hosting.')
      }
    }
    await this.store.write(next)
    return stored
  }

  /** Upload one image with the configured provider; returns its public URL. */
  async upload(raw: unknown): Promise<ImageUploadResult> {
    const input = normalizeUploadRequest(raw)
    const stored = await this.store.read()
    const settings = await this.settingsFrom(stored)
    if (!settings.enabled)
      throw new ConfigError(
        'Image hosting is not enabled. Select a provider in Settings > Image hosting.'
      )
    if (!settings.bucket || (settings.provider !== 'qiniu-kodo' && !settings.region))
      throw new ConfigError('Image hosting is not completely configured.')
    const provider = imageHostProvider(settings.provider)
    const bytes = Buffer.from(input.base64, 'base64')
    if (!bytes.byteLength) throw new ValidationError('The image is empty')
    if (bytes.byteLength > MAX_UPLOAD_BYTES)
      throw new ValidationError('The image is larger than 64 MB')
    const declared = normalizeImageMimeType(input.mimeType)
    const sniffed = sniffImageMimeType(bytes)
    // The bytes are the only trustworthy source for an image type.
    const mimeType = sniffed ?? declared
    const extension = mimeType ? imageFileExtension(mimeType) : null
    if (!mimeType || !extension) throw new ValidationError('Unsupported image type')
    const key = buildObjectKey({
      prefix: settings.pathPrefix,
      name: sanitizeName(input.name),
      extension: `.${extension}`
    })
    const plan = planImageHostUpload({
      provider: provider.id,
      bucket: settings.bucket,
      region: settings.region,
      key,
      mimeType,
      bytes,
      credentials: this.credentialsFor(stored)
    })
    const response = await fetchRedirectSafe(
      (url, init) =>
        this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) }),
      plan.request.url,
      {
        method: plan.request.method,
        headers: plan.request.headers,
        body: new Uint8Array(plan.request.body)
      }
    )
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      log.config.warn(`image host upload failed for ${provider.id}: HTTP ${response.status}`)
      throw new ConfigError(
        `Image upload failed (HTTP ${response.status})${detail ? `: ${providerError(detail)}` : ''}`
      )
    }
    return {
      url: publicUrlFor(provider.id, settings.bucket, settings.region, key, settings.publicDomain),
      key,
      bytes: bytes.byteLength
    }
  }

  private credentialsFor(stored: StoredImageHost): Record<string, string> {
    const credentials: Record<string, string> = {}
    const allowed = new Set<ImageHostCredentialField>(
      imageHostProvider(this.providerOf(stored)).fields.map((field) => field.id)
    )
    for (const field of CREDENTIAL_FIELDS) {
      const value = stored.credentials?.[field]
      if (value && allowed.has(field)) credentials[field] = value
    }
    return credentials
  }
}

function providerError(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: unknown; message?: unknown; Message?: unknown }
    const value = parsed.error ?? parsed.message ?? parsed.Message
    if (typeof value === 'string') return value.replace(/\s+/g, ' ').trim().slice(0, 200)
  } catch {
    /* not JSON: fall through to a bounded text excerpt */
  }
  return body.replace(/\s+/g, ' ').trim().slice(0, 200)
}

function sanitizeName(raw: string): string {
  const cleaned = raw
    .normalize('NFKD')
    .replace(/[^\w.-]+/g, '-')
    .replace(/\.(?:png|jpe?g|webp|gif|avif)$/i, '')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
  return cleaned || 'image'
}

function normalizeUploadRequest(raw: unknown): ImageUploadRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new ValidationError('Invalid upload request')
  const record = raw as Record<string, unknown>
  const base64 = typeof record.base64 === 'string' ? record.base64.trim() : ''
  const mimeType = typeof record.mimeType === 'string' ? record.mimeType.trim() : ''
  const name = typeof record.name === 'string' ? record.name : 'image'
  if (!base64) throw new ValidationError('The image is empty')
  return { base64, mimeType, name }
}

/** Providers the Main service supports; exposed for parity checks in tests. */
export const IMAGE_HOST_SUPPORTED_PROVIDERS = IMAGE_HOST_PROVIDERS.map((provider) => provider.id)
