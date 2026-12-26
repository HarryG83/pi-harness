import { describe, expect, it } from 'vitest'
import { VIDEO_PROTOCOL_IDS } from '../video/types'
import { imageCallScripts, videoCallScripts, mediaScriptsFor, findMediaScript } from './index'
import { compileMediaScript } from '../../main/services/media/media-script-runtime'
import { parseImageModelConfig, parseVideoModelConfig } from '../schemas/video'
import { videoMediaFromConfig } from '../video/model-config'

describe('builtin media call scripts', () => {
  it('ships one video script for every legacy protocol id', () => {
    for (const id of VIDEO_PROTOCOL_IDS) {
      const script = findMediaScript(id, 'video')
      expect(script, `missing video script ${id}`).toBeDefined()
      expect(script!.id).toBe(id)
      expect(() => compileMediaScript(script!.source)).not.toThrow()
    }
  })

  it('ships the image scripts the media menu can select', () => {
    expect(mediaScriptsFor('image').map((script) => script.id).sort()).toEqual([
      'gemini-image',
      'grok-image',
      'openai-image',
      'openai-responses-image'
    ])
    for (const script of imageCallScripts) {
      expect(() => compileMediaScript(script.source)).not.toThrow()
    }
  })

  it('keeps every script source inside the runtime size ceiling', () => {
    for (const script of [...imageCallScripts, ...videoCallScripts]) {
      expect(Buffer.byteLength(script.source, 'utf8')).toBeLessThan(256 * 1024)
      expect(script.source).toContain('async function main(params)')
    }
  })
})

describe('script model configuration', () => {
  it('reads scriptId and script from the models.json video block', () => {
    const config = parseVideoModelConfig({
      t2v: true,
      scriptId: 'custom-video',
      script: 'async function main() {}',
      protocol: 'openai-videos'
    })
    expect(config).toMatchObject({
      t2v: true,
      scriptId: 'custom-video',
      script: 'async function main() {}',
      protocol: 'openai-videos'
    })
    expect(videoMediaFromConfig(config)).toMatchObject({
      scriptId: 'custom-video',
      script: 'async function main() {}'
    })
  })

  it('reads the models.json image block and ignores a malformed one', () => {
    expect(parseImageModelConfig({ scriptId: 'gemini-image', script: 'async function main() {}' }))
      .toEqual({ scriptId: 'gemini-image', script: 'async function main() {}' })
    expect(parseImageModelConfig({ scriptId: 'bad id!' })).toBeUndefined()
    expect(parseImageModelConfig('nope')).toBeUndefined()
    expect(parseImageModelConfig({})).toBeUndefined()
  })
})
