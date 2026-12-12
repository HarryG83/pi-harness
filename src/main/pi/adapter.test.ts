import { describe, expect, it } from 'vitest'
import {
  applyVideoFormToPiModel,
  domainModelToPi,
  domainProviderToPi,
  modelToDomain,
  syncInheritedModelApis
} from './adapter'
import type { PiModelConfig } from '@shared/types/pi'

const models = (entries: Array<[string, string | undefined]>): PiModelConfig[] =>
  entries.map(([id, api]) => (api ? { id, name: id, api } : { id, name: id }))

describe('syncInheritedModelApis', () => {
  it('drops copied api so every model inherits the provider protocol', () => {
    expect(
      syncInheritedModelApis(
        models([
          ['chat-a', 'openai-completions'],
          ['chat-b', 'openai-completions']
        ]),
        'anthropic-messages',
        'openai-completions'
      ).map((model) => [model.id, model.api])
    ).toEqual([
      ['chat-a', undefined],
      ['chat-b', undefined]
    ])
  })

  it('leaves explicit per-model protocol overrides alone', () => {
    expect(
      syncInheritedModelApis(
        models([
          ['chat-a', 'openai-completions'],
          ['other', 'openai-responses']
        ]),
        'anthropic-messages',
        'openai-completions'
      ).map((model) => [model.id, model.api])
    ).toEqual([
      ['chat-a', undefined],
      ['other', 'openai-responses']
    ])
  })

  it('strips redundant api copies even when the provider protocol did not change', () => {
    expect(
      syncInheritedModelApis(
        models([['chat-a', 'anthropic-messages']]),
        'anthropic-messages',
        'anthropic-messages'
      ).map((model) => [model.id, model.api])
    ).toEqual([['chat-a', undefined]])
  })
})

describe('domainProviderToPi', () => {
  it('does not stamp provider protocol onto individual models', () => {
    const next = domainProviderToPi(
      {
        api: 'openai-completions',
        baseUrl: 'https://api.example.test/v1',
        models: models([
          ['chat-a', 'openai-completions'],
          ['other', 'google-generative-ai']
        ])
      },
      {
        protocol: 'anthropic-messages',
        baseUrl: 'https://api.example.test/anthropic',
        headers: {},
        authHeader: true
      }
    )
    expect(next.api).toBe('anthropic-messages')
    expect(next.models?.map((model) => [model.id, model.api])).toEqual([
      ['chat-a', undefined],
      ['other', 'google-generative-ai']
    ])
  })
})

describe('domainModelToPi', () => {
  it('omits api when the model follows the provider protocol', () => {
    const next = domainModelToPi(
      undefined,
      {
        modelId: 'chat-a',
        displayName: 'chat-a',
        protocol: 'anthropic-messages',
        reasoning: false,
        vision: false,
        contextWindow: null,
        maxOutputTokens: null
      },
      'anthropic-messages'
    )
    expect(next.api).toBeUndefined()
  })

  it('writes api only for an explicit per-model override', () => {
    const next = domainModelToPi(
      { id: 'chat-a', api: 'anthropic-messages' },
      {
        modelId: 'chat-a',
        displayName: 'chat-a',
        protocol: 'openai-responses',
        reasoning: false,
        vision: false,
        contextWindow: null,
        maxOutputTokens: null
      },
      'anthropic-messages'
    )
    expect(next.api).toBe('openai-responses')
  })
})

describe('modelToDomain', () => {
  it('does not advertise undeclared tools or streaming on a custom model', () => {
    const model = modelToDomain('custom', { id: 'unknown' }, 'openai-completions', undefined)
    expect(model.capabilities.tools).toBeUndefined()
    expect(model.capabilities.streaming).toBeUndefined()
    expect(model.capabilities.vision).toBeUndefined()
    expect(model.capabilities.reasoning).toBeUndefined()
    expect(model.metadata.capabilitySources).toMatchObject({
      tools: 'unknown',
      vision: 'unknown',
      streaming: 'unknown',
      reasoning: 'unknown'
    })
    expect(model.tools).toBe(false)
    expect(model.streaming).toBe(false)
  })

  it('uses Pi input modalities instead of stale metadata for vision support', () => {
    const model = modelToDomain(
      'provider',
      { id: 'multimodal', input: ['text', 'image'] },
      'openai-completions',
      { capabilities: { vision: false } }
    )

    expect(model.vision).toBe(true)
    expect(model.capabilities.vision).toBe(true)
  })

  it('uses current catalog vision capabilities when local Pi input is stale', () => {
    const model = modelToDomain(
      'zhipuai-coding-plan',
      { id: 'glm-5.3-flash', input: ['text'] },
      'openai-completions',
      undefined
    )

    expect(model.vision).toBe(true)
    expect(model.capabilities.vision).toBe(true)
  })

  it('does not report a video block for a model whose metadata mirror is empty', () => {
    const model = modelToDomain(
      'geeknow',
      { id: 'doubao-seedream-5-0-260128', input: ['text'] },
      'openai-completions',
      { capabilities: { image: true }, media: {} } as never
    )

    expect(model.video).toBeUndefined()
    expect(model.capabilities.video).toBeUndefined()
  })
})

describe('applyVideoFormToPiModel', () => {
  it('drops the routing of an explicitly disabled video model', () => {
    const next = applyVideoFormToPiModel(
      {
        id: 'doubao-seedream-5-0-260128',
        video: {
          t2v: true,
          i2v: false,
          protocol: 'volcengine',
          timeoutMs: 60_000,
          constraints: { duration: { values: [5] } }
        } as never
      },
      {
        video: { t2v: false, i2v: false },
        protocol: 'volcengine',
        constraints: { duration: { values: [5] } }
      }
    )

    // The explicit pair stays so the model-id heuristic cannot switch it on.
    expect(next.video).toEqual({ t2v: false, i2v: false, timeoutMs: 60_000 })
  })

  it('does not re-add a stale protocol after the capability is cleared', () => {
    const next = applyVideoFormToPiModel(
      { id: 'relay-model', video: { protocol: 'openai-videos' } as never },
      { video: null, protocol: 'openai-videos' }
    )

    expect(next.video).toBeUndefined()
  })

  it('leaves the block alone when the form does not carry the video state', () => {
    const existing: PiModelConfig = {
      id: 'sora-2',
      video: { protocol: 'openai-videos', constraints: { duration: { values: [8] } } }
    }
    const next = applyVideoFormToPiModel(existing, {})

    expect(next.video).toEqual(existing.video)
  })
})
