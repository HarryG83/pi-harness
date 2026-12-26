import { describe, expect, it } from 'vitest'
import { findMediaScript } from '@shared/media-scripts'
import { validateMediaScript } from '../media/media-script-runtime'
import { resolveVideoParameters, validateVideoParameters } from './video-parameters'

async function validateScript(id: string, extra: Record<string, unknown>): Promise<string[]> {
  const script = findMediaScript(id, 'video')
  if (!script) throw new Error('missing script ' + id)
  return await validateMediaScript({
    source: script.source,
    capability: 'video',
    model: 'test-model',
    baseUrl: 'https://relay.test/v1',
    prompt: 'a prompt',
    ...extra,
    runtime: {}
  })
}

describe('resolveVideoParameters', () => {
  it('applies defaults, then model overrides, then call arguments', () => {
    const { resolution, errors } = resolveVideoParameters({
      defaults: { duration: 5, aspectRatio: '16:9' },
      overrides: { duration: { mode: 'override', value: 8 } },
      call: { aspectRatio: '9:16' }
    })
    expect(errors).toEqual([])
    expect(resolution.values).toEqual({ duration: 8, aspectRatio: '9:16' })
    expect(resolution.sources).toEqual({ duration: 'model', aspectRatio: 'call' })
  })

  it('never lets a call argument undo an explicit omit', () => {
    const { resolution, errors } = resolveVideoParameters({
      overrides: { generateAudio: { mode: 'omit' } },
      call: { generateAudio: true }
    })
    expect(resolution.omitted).toEqual(['generateAudio'])
    expect(resolution.values.generateAudio).toBeUndefined()
    expect(errors).toEqual(['generateAudio is disabled for this model'])
  })

  it('treats "no audio" as what omitting the parameter already sends', () => {
    const { resolution, errors } = resolveVideoParameters({
      overrides: { generateAudio: { mode: 'omit' } },
      call: { generateAudio: false }
    })
    expect(resolution.omitted).toEqual(['generateAudio'])
    expect(resolution.values.generateAudio).toBeUndefined()
    expect(errors).toEqual([])
  })

  it('validates value shapes and the size/resolution exclusivity', () => {
    expect(resolveVideoParameters({ call: { duration: 0 } }).errors).toEqual([
      'duration must be a whole number of seconds between 1 and 60'
    ])
    expect(resolveVideoParameters({ call: { seed: -1 } }).errors).toEqual([
      'seed must be a non-negative integer'
    ])
    expect(
      resolveVideoParameters({ call: { size: '1280x720', resolution: '720p' } }).errors
    ).toEqual(['size is exclusive with resolution and aspectRatio'])
  })
})

describe('validateVideoParameters', () => {
  const capabilities = { t2v: true, i2v: false }

  it('refuses an i2v call on a model declared t2v-only', () => {
    expect(
      validateVideoParameters({
        mode: 'i2v',
        capabilities,
        values: {}
      })
    ).toEqual([
      'This model is declared text-to-video only; enable image-to-video in its media settings.'
    ])
  })

  it('lets the protocol, not a separate format, decide what may be sent', () => {
    // DashScope's wan models used to be the only shape that refused these; with
    // the format gone the router forwards them and the model decides.
    expect(
      validateVideoParameters({
        mode: 'i2v',
        capabilities: { t2v: true, i2v: true },
        values: { generateAudio: true, resolution: '720p' }
      })
    ).toEqual([])
    expect(
      validateVideoParameters({
        mode: 't2v',
        capabilities,
        values: { size: '16:9' }
      })
    ).toEqual([])
  })

  it('leaves vendor parameter rules to the call script', () => {
    // The Stability API only animates a frame; the rule lives in its script.
    return expect(validateScript('stability', { images: [] })).resolves.toEqual([
      'The Stability video API only animates a source image; text-to-video is unavailable.'
    ])
  })

  it('refuses a combined resolution and aspectRatio only where the script says so', async () => {
    await expect(
      validateScript('openai-videos', { options: { resolution: '720p', ratio: '16:9' } })
    ).resolves.toEqual([
      'resolution and aspectRatio cannot both be sent to openai-videos; send one of them or an explicit size'
    ])
    // Vendor scripts map both fields independently, so the same combination stays valid there.
    await expect(
      validateScript('dashscope', { options: { resolution: '720p', ratio: '16:9' } })
    ).resolves.toEqual([])
  })
  it('checks the values a model declares instead of a shared range', () => {
    expect(
      validateVideoParameters({
        mode: 't2v',
        capabilities: { t2v: true, i2v: false },
        values: { duration: 8 },
        constraints: { duration: { values: [30] } }
      })
    ).toEqual(['duration must be one of 30 for this model'])
    expect(
      validateVideoParameters({
        mode: 't2v',
        capabilities: { t2v: true, i2v: false },
        values: { duration: 30 },
        constraints: { duration: { values: [30] } }
      })
    ).toEqual([])
    expect(
      validateVideoParameters({
        mode: 't2v',
        capabilities: { t2v: true, i2v: false },
        values: { duration: 20 },
        constraints: { duration: { min: 4, max: 15 } }
      })
    ).toEqual(['duration must be between 4 and 15 for this model'])
  })

  it('refuses an aspect ratio or resolution the model does not accept', () => {
    const constraints = {
      aspectRatio: { values: ['16:9', '9:16'] },
      resolution: { values: ['480p'] }
    }
    expect(
      validateVideoParameters({
        mode: 't2v',
        capabilities: { t2v: true, i2v: false },
        values: { aspectRatio: '21:9', resolution: '1080p' },
        constraints
      })
    ).toEqual([
      'resolution must be one of 480p for this model',
      'aspectRatio must be one of 16:9, 9:16 for this model'
    ])
    expect(
      validateVideoParameters({
        mode: 't2v',
        capabilities: { t2v: true, i2v: false },
        values: { aspectRatio: '9:16', resolution: '480P' },
        constraints
      })
    ).toEqual([])
  })
})
