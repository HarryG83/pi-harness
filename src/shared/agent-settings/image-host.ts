import { z } from 'zod'

/**
 * Image hosting providers (object storage) the app can upload images to.
 * Technical facts (endpoints, credential fields) live here so Main and the
 * renderer agree; user-facing wording stays in i18n under `agentSettings.imageHost`.
 */
export const IMAGE_HOST_PROVIDER_IDS = ['tencent-cos', 'aliyun-oss', 'qiniu-kodo'] as const
export type ImageHostProviderId = (typeof IMAGE_HOST_PROVIDER_IDS)[number]

export type ImageHostCredentialField =
  | 'secretId'
  | 'secretKey'
  | 'accessKeyId'
  | 'accessKeySecret'
  | 'accessKey'
  | 'secretKeyQiniu'

export interface ImageHostProviderField {
  /** Placeholder key in `agentSettings.imageHost.fields`; also the input name. */
  id: ImageHostCredentialField
  /** Whether the value is a secret (masked by default in the settings form). */
  secret: boolean
  /** Default region for providers whose endpoints are region-scoped. */
  placeholder?: string
}

export interface ImageHostProvider {
  id: ImageHostProviderId
  docs: string
  /** Chinese display name; the UI localizes it through `agentSettings.imageHostProviders`. */
  fields: readonly ImageHostProviderField[]
}

export const IMAGE_HOST_PROVIDERS: readonly ImageHostProvider[] = [
  {
    id: 'tencent-cos',
    docs: 'https://cloud.tencent.com/document/product/436/7751',
    fields: [
      { id: 'secretId', secret: false },
      { id: 'secretKey', secret: true }
    ]
  },
  {
    id: 'aliyun-oss',
    docs: 'https://help.aliyun.com/document_detail/31947.html',
    fields: [
      { id: 'accessKeyId', secret: false },
      { id: 'accessKeySecret', secret: true }
    ]
  },
  {
    id: 'qiniu-kodo',
    docs: 'https://developer.qiniu.com/kodo/1312/upload',
    fields: [
      { id: 'accessKey', secret: false },
      { id: 'secretKeyQiniu', secret: true }
    ]
  }
]

export function imageHostProvider(id: ImageHostProviderId): ImageHostProvider {
  const provider = IMAGE_HOST_PROVIDERS.find((entry) => entry.id === id)
  if (!provider) throw new Error(`Unknown image host provider: ${id}`)
  return provider
}

export const imageHostProviderIdSchema = z.enum(IMAGE_HOST_PROVIDER_IDS)

const bucketSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'Bucket name is invalid')

const regionSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'Region is invalid')

const pathPrefixSchema = z
  .string()
  .max(256)
  .refine((value) => !value.includes('\0') && !value.includes('..'), 'Prefix is invalid')

const domainSchema = z
  .string()
  .max(1024)
  .refine((value) => /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:\/[^\s]*)?$/.test(value), 'Use an https:// address')

/** Credential inputs: a non-empty value replaces the stored one, `clear` removes it. */
export const imageHostCredentialsSchema = z
  .strictObject({
    secretId: z.string().min(1).max(512).optional(),
    secretKey: z.string().min(1).max(2048).optional(),
    accessKeyId: z.string().min(1).max(512).optional(),
    accessKeySecret: z.string().min(1).max(2048).optional(),
    accessKey: z.string().min(1).max(512).optional(),
    secretKeyQiniu: z.string().min(1).max(2048).optional()
  })
  .partial()

export const imageHostSaveSchema = z.strictObject({
  /** The single switch: whether image hosting is enabled. */
  enabled: z.boolean(),
  provider: imageHostProviderIdSchema,
  bucket: bucketSchema,
  /** Region for Tencent COS (COS_REGION), Alibaba Cloud OSS and Qiniu Kodo. */
  region: regionSchema.optional(),
  /** Optional key prefix inside the bucket; a `/` is added on upload. */
  pathPrefix: pathPrefixSchema.optional(),
  /** Public CDN / custom domain that replaces the computed default URL. */
  publicDomain: domainSchema.optional(),
  credentials: imageHostCredentialsSchema.optional(),
  /** Secret field ids whose stored value should be removed. */
  clear: z.array(z.enum(['secretKey', 'accessKeySecret', 'secretKeyQiniu'])).max(3).optional()
})
export type ImageHostSaveInput = z.infer<typeof imageHostSaveSchema>

export interface ImageHostSettings {
  /** Whether image hosting is enabled. */
  enabled: boolean
  provider: ImageHostProviderId
  bucket: string
  region: string
  pathPrefix: string
  publicDomain: string
  /** Which credential fields currently have a stored value. */
  hasCredentials: Partial<Record<ImageHostCredentialField, boolean>>
  /**
   * The stored value of every credential field of the current provider.
   * Lets the settings form mask the saved value and reveal it on demand.
   */
  values?: Partial<Record<ImageHostCredentialField, string>>
}

export const emptyImageHostSettings: ImageHostSettings = {
  enabled: false,
  provider: 'tencent-cos',
  bucket: '',
  region: '',
  pathPrefix: '',
  publicDomain: '',
  hasCredentials: {}
}

export interface ImageUploadRequest {
  /** Raw image bytes, base64 encoded. */
  base64: string
  mimeType: string
  /** File name stem without extension; the extension comes from the mime type. */
  name: string
}

export interface ImageUploadResult {
  url: string
  /** Object key inside the bucket. */
  key: string
  bytes: number
}
