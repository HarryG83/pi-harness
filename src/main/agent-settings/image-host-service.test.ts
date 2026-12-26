// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { JsonStore } from '../services/storage'
import { ImageHostService, DEFAULT_IMAGE_HOST, type StoredImageHost } from './image-host-service'
import { buildObjectKey, defaultPublicUrl, publicUrlFor } from './image-host-protocols'

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const base64 = PNG.toString('base64')

let temp: string, file: string, service: ImageHostService, fetchMock: ReturnType<typeof vi.fn>

beforeEach(async () => {
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'harness-image-host-'))
  file = path.join(temp, 'image-host.json')
  fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 200 }))
  service = new ImageHostService(
    new JsonStore<StoredImageHost>(file, DEFAULT_IMAGE_HOST),
    fetchMock as never
  )
})
afterEach(async () => {
  await fs.rm(temp, { force: true, recursive: true })
})

describe('image host settings', () => {
  it('starts disabled with nothing configured', async () => {
    await expect(service.settings()).resolves.toEqual({
      enabled: false,
      provider: 'tencent-cos',
      bucket: '',
      region: '',
      pathPrefix: '',
      publicDomain: '',
      hasCredentials: {},
      values: {}
    })
  })

  it('stores credentials inside image-host.json and reports them as saved', async () => {
    const saved = await service.save({
      enabled: true,
      provider: 'tencent-cos',
      bucket: 'my-bucket',
      region: 'ap-chengdu',
      credentials: { secretId: 'AKID-page', secretKey: 'sk-cos-fixture' }
    })
    expect(saved).toEqual({
      enabled: true,
      provider: 'tencent-cos',
      bucket: 'my-bucket',
      region: 'ap-chengdu',
      pathPrefix: '',
      publicDomain: '',
      hasCredentials: { secretId: true, secretKey: true },
      values: { secretId: 'AKID-page', secretKey: 'sk-cos-fixture' }
    })
    const raw = await fs.readFile(file, 'utf8')
    expect(JSON.parse(raw)).toEqual({
      enabled: true,
      provider: 'tencent-cos',
      bucket: 'my-bucket',
      region: 'ap-chengdu',
      pathPrefix: '',
      publicDomain: '',
      credentials: { secretId: 'AKID-page', secretKey: 'sk-cos-fixture' }
    })
  })

  it('refuses to enable without a bucket, region or complete credentials', async () => {
    await expect(
      service.save({
          enabled: true,
        provider: 'aliyun-oss',
        bucket: '',
        region: 'cn-hangzhou',
        credentials: { accessKeyId: 'LTAI', accessKeySecret: 'secret' }
      })
    ).rejects.toThrow('bucket')
    await expect(
      service.save({
          enabled: true,
        provider: 'aliyun-oss',
        bucket: 'bucket',
        region: '',
        credentials: { accessKeyId: 'LTAI', accessKeySecret: 'secret' }
      })
    ).rejects.toThrow('region')
    await expect(
      service.save({
          enabled: true,
        provider: 'aliyun-oss',
        bucket: 'bucket',
        region: 'cn-hangzhou'
      })
    ).rejects.toThrow('credentials')
    await expect(service.settings()).resolves.toMatchObject({ enabled: false })
  })

  it('allows saving an incomplete configuration while disabled', async () => {
    const saved = await service.save({
      enabled: false,
      provider: 'qiniu-kodo',
      bucket: 'kodo-bucket'
    })
    expect(saved).toMatchObject({ enabled: false, provider: 'qiniu-kodo', bucket: 'kodo-bucket' })
  })

  it('keeps saved credentials when a later save omits them and clears on request', async () => {
    await service.save({
      enabled: true,
      provider: 'aliyun-oss',
      bucket: 'bucket',
      region: 'cn-hangzhou',
      credentials: { accessKeyId: 'LTAI', accessKeySecret: 'secret' }
    })
    const kept = await service.save({
      enabled: true,
      provider: 'aliyun-oss',
      bucket: 'bucket',
      region: 'cn-hangzhou',
      pathPrefix: 'images'
    })
    expect(kept.hasCredentials).toEqual({ accessKeyId: true, accessKeySecret: true })
    expect(kept.pathPrefix).toBe('images')
    const cleared = await service.save({
      enabled: false,
      provider: 'aliyun-oss',
      bucket: 'bucket',
      region: 'cn-hangzhou',
      clear: ['accessKeySecret']
    })
    expect(cleared.hasCredentials).toEqual({ accessKeyId: true })
    const clearedFile = JSON.parse(await fs.readFile(file, 'utf8')) as StoredImageHost
    expect(clearedFile.credentials).toEqual({ accessKeyId: 'LTAI' })
  })

  it('drops the previous provider credentials when switching providers', async () => {
    await service.save({
      enabled: true,
      provider: 'tencent-cos',
      bucket: 'cos-bucket',
      region: 'ap-chengdu',
      credentials: { secretId: 'AKID', secretKey: 'cos-secret' }
    })
    const saved = await service.save({
      enabled: false,
      provider: 'qiniu-kodo',
      bucket: 'kodo-bucket',
      region: 'z0',
      credentials: { accessKey: 'qiniu-ak', secretKeyQiniu: 'qiniu-sk' }
    })
    expect(saved.hasCredentials).toEqual({ accessKey: true, secretKeyQiniu: true })
    const raw = JSON.parse(await fs.readFile(file, 'utf8')) as StoredImageHost
    expect(raw.credentials).toEqual({
      accessKey: 'qiniu-ak',
      secretKeyQiniu: 'qiniu-sk'
    })
  })

  it('rejects credential fields that do not belong to the selected provider', async () => {
    await expect(
      service.save({
          enabled: false,
        provider: 'aliyun-oss',
        bucket: 'bucket',
        region: 'cn-hangzhou',
        credentials: { secretKey: 'wrong-provider' }
      })
    ).rejects.toThrow('Unknown credential field')
  })
})

describe('image hosting upload', () => {
  beforeEach(async () => {
    await service.save({
      enabled: true,
      provider: 'tencent-cos',
      bucket: 'my-bucket',
      region: 'ap-chengdu',
      pathPrefix: 'images/',
      credentials: { secretId: 'AKID-page', secretKey: 'sk-cos-fixture' }
    })
  })

  it('uploads through a signed COS PUT and returns the public URL', async () => {
    const result = await service.upload({ base64, mimeType: 'image/png', name: 'shot' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(init.method).toBe('PUT')
    expect(url).toMatch(/^https:\/\/my-bucket\.cos\.ap-chengdu\.myqcloud\.com\/images\/\d{4}\/\d{2}\/\d{2}\/shot\.png$/)
    const headers = init.headers as Record<string, string>
    expect(headers['Content-Type']).toBe('image/png')
    expect(headers.Authorization).toContain('q-sign-algorithm=sha1')
    expect(headers.Authorization).toContain('q-ak=AKID-page')
    expect(init.body).toBeInstanceOf(Uint8Array)
    expect(result.key).toMatch(/^images\/\d{4}\/\d{2}\/\d{2}\/shot\.png$/)
    expect(result.url).toBe(`https://my-bucket.cos.ap-chengdu.myqcloud.com/${result.key}`)
    expect(result.bytes).toBe(PNG.byteLength)
  })

  it('uses the custom domain when configured', async () => {
    await service.save({
      enabled: true,
      provider: 'tencent-cos',
      bucket: 'my-bucket',
      region: 'ap-chengdu',
      publicDomain: 'https://cdn.example.com/',
      credentials: { secretId: 'AKID-page', secretKey: 'sk-cos-fixture' }
    })
    const result = await service.upload({ base64, mimeType: 'image/png', name: 'shot' })
    expect(result.url.startsWith('https://cdn.example.com/')).toBe(true)
  })

  it('signs Alibaba Cloud OSS uploads with an OSS header signature', async () => {
    await service.save({
      enabled: true,
      provider: 'aliyun-oss',
      bucket: 'oss-bucket',
      region: 'cn-hangzhou',
      credentials: { accessKeyId: 'LTAI-page', accessKeySecret: 'oss-secret' }
    })
    fetchMock.mockClear()
    const result = await service.upload({ base64, mimeType: 'image/png', name: 'shot' })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toMatch(/^https:\/\/oss-bucket\.oss-cn-hangzhou\.aliyuncs\.com\//)
    const headers = init.headers as Record<string, string>
    expect(headers.Authorization).toMatch(/^OSS LTAI-page:/)
    expect(headers['Content-MD5']).toBeTruthy()
    expect(result.url).toBe(`https://oss-bucket.oss-cn-hangzhou.aliyuncs.com/${result.key}`)
  })

  it('uploads to Qiniu Kodo with an upload token scoped to the object key', async () => {
    await service.save({
      enabled: true,
      provider: 'qiniu-kodo',
      bucket: 'kodo-bucket',
      region: 'z0',
      credentials: { accessKey: 'qiniu-ak', secretKeyQiniu: 'qiniu-sk' }
    })
    fetchMock.mockClear()
    const result = await service.upload({ base64, mimeType: 'image/png', name: 'shot' })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`https://kodo-bucket.qiniup.com/${result.key}`)
    const headers = init.headers as Record<string, string>
    expect(headers.Authorization).toMatch(/^UpToken qiniu-ak:/)
    expect(result.url).toBe(`https://kodo-bucket.qiniucdn.com/${result.key}`)
  })

  it('refuses to upload while hosting is disabled or the image is not supported', async () => {
    await service.save({
      enabled: false,
      provider: 'tencent-cos',
      bucket: 'my-bucket',
      region: 'ap-chengdu',
      credentials: { secretId: 'AKID-page', secretKey: 'sk-cos-fixture' }
    })
    await expect(service.upload({ base64, mimeType: 'image/png', name: 'shot' })).rejects.toThrow(
      'not enabled'
    )
    await service.save({
      enabled: true,
      provider: 'tencent-cos',
      bucket: 'my-bucket',
      region: 'ap-chengdu'
    })
    await expect(
      service.upload({
        base64: Buffer.from('not an image').toString('base64'),
        mimeType: 'application/octet-stream',
        name: 'x'
      })
    ).rejects.toThrow('Unsupported image type')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reports a provider failure without leaking the response body beyond its error code', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'AccessDenied' }), { status: 403 })
    )
    await expect(service.upload({ base64, mimeType: 'image/png', name: 'shot' })).rejects.toThrow(
      'HTTP 403'
    )
    await expect(service.upload({ base64, mimeType: 'image/png', name: 'shot' })).resolves.toMatchObject({
      bytes: PNG.byteLength
    })
  })

  it('rejects a redirect to a host that is not a storage endpoint', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('', { status: 307, headers: { location: 'https://evil.example/steal' } })
    )
    await expect(service.upload({ base64, mimeType: 'image/png', name: 'shot' })).rejects.toThrow(
      'unexpected host'
    )
  })
})

describe('object key and URL helpers', () => {
  it('groups uploads by date and optional prefix', () => {
    const at = new Date('2026-03-04T05:06:07Z')
    expect(buildObjectKey({ prefix: '', name: 'shot', extension: '.png', at })).toBe(
      '2026/03/04/shot.png'
    )
    expect(buildObjectKey({ prefix: '/images/', name: 'shot', extension: '.jpg', at })).toBe(
      'images/2026/03/04/shot.jpg'
    )
  })

  it('computes default endpoints per provider', () => {
    expect(defaultPublicUrl('tencent-cos', 'b', 'ap-chengdu', 'a/b c.png')).toBe(
      'https://b.cos.ap-chengdu.myqcloud.com/a/b%20c.png'
    )
    expect(defaultPublicUrl('aliyun-oss', 'b', 'cn-hangzhou', 'k.png')).toBe(
      'https://b.oss-cn-hangzhou.aliyuncs.com/k.png'
    )
    expect(defaultPublicUrl('qiniu-kodo', 'b', 'z0', 'k.png')).toBe('https://b.qiniucdn.com/k.png')
    expect(publicUrlFor('tencent-cos', 'b', 'ap-chengdu', 'k.png', 'https://cdn.example.com/')).toBe(
      'https://cdn.example.com/k.png'
    )
  })
})
