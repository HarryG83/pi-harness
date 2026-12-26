import { beforeEach, describe, expect, it, vi } from 'vitest'

const resizeImage = vi.hoisted(() => vi.fn())
vi.mock('../agent/pi-sdk', () => ({ loadPiCodingAgent: async () => ({ resizeImage }) }))

import {
  hostedImageEntries,
  hostedPromptImageEntries,
  hostMissingPayloadImages,
  normalizePromptImage,
  referenceImageName,
  replaceHostedImageDataUrls,
  uploadReferenceImages
} from './reference-image-upload'
import { imageDataUrlKey } from '../../../resources/desktop-extension/image-host.mjs'
import type { ReferenceImageUploader } from './image-host-service'
import type { ImageHostSettings, ImageUploadRequest } from '@shared/agent-settings/image-host'

function uploader(enabled: boolean): ReferenceImageUploader & {
  settings: ReturnType<typeof vi.fn>
  upload: ReturnType<typeof vi.fn>
} {
  return {
    settings: vi.fn(async () => ({ enabled }) as ImageHostSettings),
    upload: vi.fn(async (input: ImageUploadRequest) => ({
      url: `https://cdn.test/${input.name}.png`,
      key: input.name,
      bytes: 4
    }))
  }
}

beforeEach(() => {
  resizeImage.mockReset()
  resizeImage.mockImplementation(async (bytes: Uint8Array, mimeType: string) => ({
    data: Buffer.from(bytes).toString('base64'),
    mimeType,
    originalWidth: 1,
    originalHeight: 1,
    width: 1,
    height: 1,
    wasResized: false
  }))
})

describe('reference image uploads', () => {
  it('strips file extensions and falls back for empty names', () => {
    expect(referenceImageName('shot.png', 'fallback')).toBe('shot')
    expect(referenceImageName('C:\\pictures\\我的 图.JPEG', 'fallback')).toBe('我的 图')
    expect(referenceImageName('', 'fallback')).toBe('fallback')
  })

  it('uploads every reference when hosting is enabled and returns their URLs', async () => {
    const host = uploader(true)
    const urls = await uploadReferenceImages(host, [
      { base64: 'AAAA', mimeType: 'image/png', name: 'first.png' },
      { base64: 'BBBB', mimeType: 'image/jpeg' }
    ])
    expect(urls).toEqual(['https://cdn.test/first.png', 'https://cdn.test/reference-2.png'])
    expect(host.upload.mock.calls).toEqual([
      [{ base64: 'AAAA', mimeType: 'image/png', name: 'first' }],
      [{ base64: 'BBBB', mimeType: 'image/jpeg', name: 'reference-2' }]
    ])
  })

  it('does nothing when hosting is disabled', async () => {
    const host = uploader(false)
    await expect(
      uploadReferenceImages(host, [{ base64: 'AAAA', mimeType: 'image/png', name: 'first' }])
    ).resolves.toBeNull()
    expect(host.upload).not.toHaveBeenCalled()
  })

  it('propagates an upload failure instead of silently sending base64', async () => {
    const host = uploader(true)
    host.upload.mockRejectedValueOnce(new Error('upload denied'))
    await expect(
      uploadReferenceImages(host, [{ base64: 'AAAA', mimeType: 'image/png', name: 'first' }])
    ).rejects.toThrow('upload denied')
  })

  it('returns hash-keyed hosted entries for outgoing payload rewriting', async () => {
    const host = uploader(true)
    const entries = await hostedImageEntries(host, [
      { base64: 'AAAA', mimeType: 'image/png', name: 'first.png' },
      { base64: 'BBBB', mimeType: 'image/jpeg' }
    ])
    expect(entries).toEqual([
      { key: imageDataUrlKey('image/png', 'AAAA'), url: 'https://cdn.test/first.png' },
      { key: imageDataUrlKey('image/jpeg', 'BBBB'), url: 'https://cdn.test/reference-2.png' }
    ])
  })

  it('returns no entries when hosting is disabled', async () => {
    const host = uploader(false)
    await expect(
      hostedImageEntries(host, [{ base64: 'AAAA', mimeType: 'image/png', name: 'first' }])
    ).resolves.toBeNull()
  })

  it('rewrites only matching image data URLs in a provider payload', () => {
    const hosted = new Map([[imageDataUrlKey('image/png', 'AAAA'), 'https://cdn.test/a.png']])
    const payload = {
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'keep me' },
            {
              type: 'image_url',
              image_url: { url: 'data:image/png;base64,AAAA' }
            },
            {
              type: 'image_url',
              image_url: { url: 'data:image/png;base64,BBBB' }
            }
          ]
        }
      ]
    }
    expect(replaceHostedImageDataUrls(payload, hosted)).toEqual({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'keep me' },
            { type: 'image_url', image_url: { url: 'https://cdn.test/a.png' } },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,BBBB' } }
          ]
        }
      ]
    })
  })
})

describe('prompt image hosting', () => {
  it('uploads the image exactly as Pi normalizes it before sending', async () => {
    const host = uploader(true)
    const original = Buffer.from('original-image').toString('base64')
    const resized = Buffer.from('resized-image').toString('base64')
    resizeImage.mockResolvedValueOnce({
      data: resized,
      mimeType: 'image/jpeg',
      originalWidth: 1024,
      originalHeight: 2048,
      width: 1000,
      height: 2000,
      wasResized: true
    })

    const entries = await hostedPromptImageEntries(host, [
      { base64: original, mimeType: 'image/jpg', name: 'image-1' }
    ])

    expect(resizeImage).toHaveBeenCalledWith(Buffer.from('original-image'), 'image/jpeg', undefined)
    expect(host.upload).toHaveBeenCalledWith({
      base64: resized,
      mimeType: 'image/jpeg',
      name: 'image-1'
    })
    expect(entries).toEqual([
      {
        key: imageDataUrlKey('image/jpeg', resized),
        url: 'https://cdn.test/image-1.png'
      }
    ])
  })

  it('respects autoResize=false and only normalizes the mime type', async () => {
    const data = Buffer.from('tiny').toString('base64')
    await expect(
      normalizePromptImage({ base64: data, mimeType: 'image/JPG' }, { autoResizeImages: false })
    ).resolves.toEqual({ data, mimeType: 'image/jpeg' })
    expect(resizeImage).not.toHaveBeenCalled()
  })

  it('skips images Pi cannot normalize instead of uploading mismatched bytes', async () => {
    const host = uploader(true)
    resizeImage.mockResolvedValueOnce(null)
    await expect(
      hostedPromptImageEntries(host, [
        { base64: Buffer.from('bad').toString('base64'), mimeType: 'image/png', name: 'image-1' }
      ])
    ).resolves.toEqual([])
    expect(host.upload).not.toHaveBeenCalled()
  })

  it('uploads missing payload images (resized or historical) and rewrites their URLs', async () => {
    const host = uploader(true)
    const map = new Map([[imageDataUrlKey('image/png', 'AAAA'), 'https://cdn.test/known.png']])
    const resized = Buffer.from('resized').toString('base64')
    const payload = {
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
            { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${resized}` } }
          ]
        }
      ]
    }

    const rewritten = await hostMissingPayloadImages(payload, map, host)
    const name = `image-${imageDataUrlKey('image/jpeg', resized).slice(0, 12)}`
    const url = `https://cdn.test/${name}.png`

    expect(host.upload).toHaveBeenCalledWith({
      base64: resized,
      mimeType: 'image/jpeg',
      name
    })
    expect(map.get(imageDataUrlKey('image/jpeg', resized))).toBe(url)
    expect(rewritten).toEqual({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: 'https://cdn.test/known.png' } },
            { type: 'image_url', image_url: { url } }
          ]
        }
      ]
    })
  })

  it('leaves payload images untouched when hosting is switched off', async () => {
    const host = uploader(false)
    const payload = {
      messages: [
        { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }
      ]
    }
    const rewritten = await hostMissingPayloadImages(payload, new Map(), host)
    expect(host.upload).not.toHaveBeenCalled()
    expect(rewritten).toEqual(payload)
  })
})
