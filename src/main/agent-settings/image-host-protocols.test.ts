// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createHash, createHmac } from 'node:crypto'
import {
  buildObjectKey,
  fetchRedirectSafe,
  planImageHostUpload,
  qiniuUploadToken
} from './image-host-protocols'

const at = new Date('2026-03-04T05:06:07Z')
const bytes = Buffer.from('image-bytes-fixture')

function cosAuthorization(
  secretId: string,
  secretKey: string,
  method: string,
  path: string,
  headers: Record<string, string>,
  keyTime: string
): string {
  const signKey = createHmac('sha1', secretKey).update(keyTime).digest('hex')
  const list = Object.keys(headers).sort()
  const headerString = list
    .map(
      (name) =>
        `${name}=${encodeURIComponent(headers[name]).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`
    )
    .join('&')
  const httpString = `${method.toLowerCase()}\n${path}\n\n${headerString}\n`
  const stringToSign = `sha1\n${keyTime}\n${createHash('sha1').update(httpString).digest('hex')}\n`
  const signature = createHmac('sha1', signKey).update(stringToSign).digest('hex')
  return `q-sign-algorithm=sha1&q-ak=${secretId}&q-sign-time=${keyTime}&q-key-time=${keyTime}&q-header-list=${list.join(';')}&q-url-param-list=&q-signature=${signature}`
}

describe('image host request plans', () => {
  it('signs Tencent COS PUT requests the way the COS SDK does', () => {
    const plan = planImageHostUpload({
      provider: 'tencent-cos',
      bucket: 'my-bucket',
      region: 'ap-chengdu',
      key: 'images/shot.png',
      mimeType: 'image/png',
      bytes,
      credentials: { secretId: 'AKIDpage', secretKey: 'cos-secret' },
      at
    })
    expect(plan.request.url).toBe('https://my-bucket.cos.ap-chengdu.myqcloud.com/images/shot.png')
    const keyTime = `${Math.floor(at.getTime() / 1000) - 60};${Math.floor(at.getTime() / 1000) + 3600}`
    const expected = cosAuthorization(
      'AKIDpage',
      'cos-secret',
      'PUT',
      '/images/shot.png',
      { 'content-type': 'image/png', host: 'my-bucket.cos.ap-chengdu.myqcloud.com' },
      keyTime
    )
    expect(plan.request.headers.Authorization).toBe(expected)
    expect(plan.request.headers['Content-Type']).toBe('image/png')
    expect(plan.request.body).toBe(bytes)
  })

  it('signs Alibaba Cloud OSS PUT requests with an md5 and the canonical resource', () => {
    const plan = planImageHostUpload({
      provider: 'aliyun-oss',
      bucket: 'oss-bucket',
      region: 'cn-hangzhou',
      key: 'shot.png',
      mimeType: 'image/png',
      bytes,
      credentials: { accessKeyId: 'LTAIpage', accessKeySecret: 'oss-secret' },
      at
    })
    expect(plan.request.url).toBe('https://oss-bucket.oss-cn-hangzhou.aliyuncs.com/shot.png')
    const md5 = createHash('md5').update(bytes).digest('base64')
    const date = at.toUTCString()
    const signature = createHmac('sha256', 'oss-secret')
      .update(`PUT\n${md5}\nimage/png\n${date}\n/oss-bucket/shot.png`)
      .digest('base64')
    expect(plan.request.headers['Content-MD5']).toBe(md5)
    expect(plan.request.headers.Date).toBe(date)
    expect(plan.request.headers.Authorization).toBe(`OSS LTAIpage:${signature}`)
  })

  it('builds a Qiniu upload token whose policy only allows this object key', () => {
    const accessKey = 'qiniu-ak'
    const secretKey = 'qiniu-sk'
    const deadline = Math.floor(at.getTime() / 1000) + 3600
    const token = qiniuUploadToken(accessKey, secretKey, { scope: 'kodo-bucket:shot.png', deadline })
    const [ak, signature, encodedPolicy] = token.split(':')
    expect(ak).toBe(accessKey)
    const expectedSignature = createHmac('sha1', secretKey)
      .update(`${accessKey}:${encodedPolicy}`)
      .digest('base64url')
    expect(signature).toBe(expectedSignature)
    expect(JSON.parse(Buffer.from(encodedPolicy, 'base64url').toString())).toEqual({
      scope: 'kodo-bucket:shot.png',
      deadline
    })

    const plan = planImageHostUpload({
      provider: 'qiniu-kodo',
      bucket: 'kodo-bucket',
      region: 'z0',
      key: 'shot.png',
      mimeType: 'image/png',
      bytes,
      credentials: { accessKey, secretKeyQiniu: secretKey },
      at
    })
    expect(plan.request.url).toBe('https://kodo-bucket.qiniup.com/shot.png')
    expect(plan.request.headers.Authorization).toBe(`UpToken ${token}`)
    expect(plan.defaultUrl).toBe('https://kodo-bucket.qiniucdn.com/shot.png')
  })

  it('rejects incomplete credentials per provider', () => {
    const base = {
      bucket: 'b',
      region: 'r',
      key: 'k.png',
      mimeType: 'image/png',
      bytes,
      at
    }
    expect(() => planImageHostUpload({ ...base, provider: 'tencent-cos', credentials: {} })).toThrow(
      'SecretId'
    )
    expect(() => planImageHostUpload({ ...base, provider: 'aliyun-oss', credentials: {} })).toThrow(
      'AccessKey'
    )
    expect(() => planImageHostUpload({ ...base, provider: 'qiniu-kodo', credentials: {} })).toThrow(
      'Access Key'
    )
  })

  it('encodes object keys segment by segment', () => {
    expect(buildObjectKey({ prefix: 'im g/', name: 'a b', extension: '.png', at })).toBe(
      'im g/2026/03/04/a b.png'
    )
  })
})

describe('redirect-safe upload transport', () => {
  it('follows a redirect to another storage host and keeps the signed headers', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('', { status: 307, headers: { location: 'https://other.cos.ap-chengdu.myqcloud.com/k.png' } })
      )
      .mockResolvedValueOnce(new Response('', { status: 200 }))
    const response = await fetchRedirectSafe(fetchImpl, 'https://bucket.cos.ap-chengdu.myqcloud.com/k.png', {
      method: 'PUT',
      headers: { Authorization: 'signed' },
      body: new Uint8Array([1])
    })
    expect(response.status).toBe(200)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(fetchImpl.mock.calls[1][0]).toBe('https://other.cos.ap-chengdu.myqcloud.com/k.png')
    expect(fetchImpl.mock.calls[1][1]).toMatchObject({
      method: 'PUT',
      headers: { Authorization: 'signed' },
      redirect: 'manual'
    })
  })

  it('refuses redirects to other hosts and plain http', async () => {
    const foreign = vi.fn().mockResolvedValueOnce(
      new Response('', { status: 302, headers: { location: 'https://evil.example/k.png' } })
    )
    await expect(fetchRedirectSafe(foreign, 'https://bucket.cos.ap-chengdu.myqcloud.com/k.png', { method: 'PUT' })).rejects.toThrow('unexpected host')
    const insecure = vi.fn().mockResolvedValueOnce(
      new Response('', { status: 302, headers: { location: 'http://bucket.cos.ap-chengdu.myqcloud.com/k.png' } })
    )
    await expect(fetchRedirectSafe(insecure, 'https://bucket.cos.ap-chengdu.myqcloud.com/k.png', { method: 'PUT' })).rejects.toThrow('unexpected host')
  })
})
