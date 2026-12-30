import { describe, expect, it } from 'vitest'
import { PROVIDER_PRESETS } from '@shared/constants/provider-presets'
import {
  INFINITE_CANVAS_CHANNEL_PROVIDERS,
  RECOMMENDED_PROVIDER_IDS,
  RECOMMENDED_PROVIDER_PRESETS
} from './infinite-canvas-providers'
import { buildAddCatalog } from '@shared/providers/add-catalog'

describe('recommended providers from infinite-canvas', () => {
  it('adds every recommended channel as a selectable provider preset', () => {
    expect(RECOMMENDED_PROVIDER_PRESETS).toHaveLength(12)
    for (const preset of RECOMMENDED_PROVIDER_PRESETS) {
      expect(PROVIDER_PRESETS.some((entry) => entry.id === preset.id)).toBe(true)
      expect(preset.protocol).toBe('openai-completions')
      expect(preset.defaultBaseUrl).toMatch(/^https:\/\/.+\/v1$/)
      expect(preset.authHeader).toBe(true)
      expect(preset.sources).toEqual(['infinite-canvas'])
      // The key is never shipped: the preset only carries a placeholder and the
      // provider form leaves the secret for the user to type.
      expect(preset.placeholderApiKey).toBe('sk-...')
      expect(preset).not.toHaveProperty('apiKey')
      expect(preset.models).toEqual([])
    }
    expect(new Set(PROVIDER_PRESETS.map((preset) => preset.id)).size).toBe(
      PROVIDER_PRESETS.length
    )
  })

  it('prefixes the recommended channels with the infinite-canvas base URL version root', () => {
    const byId = new Map(RECOMMENDED_PROVIDER_PRESETS.map((preset) => [preset.id, preset]))
    expect(byId.get('apimart')?.defaultBaseUrl).toBe('https://api.apimart.ai/v1')
    expect(byId.get('metaso')?.defaultBaseUrl).toBe('https://metaso.cn/api/v1')
    expect(byId.get('88api')?.defaultBaseUrl).toBe('https://88api.net/v1')
    expect(byId.get('kunrouai')?.name).toBe('坤肉AI')
  })

  it('lists the recommended providers in their own infinite-canvas category first', () => {
    const sections = buildAddCatalog(PROVIDER_PRESETS, '')
    expect(sections[0]?.group).toBe('infinite-canvas')
    expect(sections[0]?.presets.map((preset) => preset.id)).toEqual(
      INFINITE_CANVAS_CHANNEL_PROVIDERS.map((channel) => channel.id)
    )
    expect(RECOMMENDED_PROVIDER_IDS).toEqual(
      INFINITE_CANVAS_CHANNEL_PROVIDERS.map((channel) => channel.id)
    )
    // Custom providers stay selectable after the recommended ones.
    const custom = sections.find((section) => section.group === 'custom')
    expect(custom?.presets.map((preset) => preset.id)).toContain('openai-compatible')
    // The menu keeps the upstream infinite-canvas order (APIMart before ModelGo).
    expect(sections[0]?.presets.map((preset) => preset.id).slice(0, 3)).toEqual([
      'kunrouai',
      'apimart',
      'modelgo'
    ])
    // Searching the category name also finds the recommended providers.
    const found = buildAddCatalog(PROVIDER_PRESETS, 'infinite-canvas')
    expect(found.flatMap((section) => section.presets.map((preset) => preset.id))).toEqual(
      INFINITE_CANVAS_CHANNEL_PROVIDERS.map((channel) => channel.id)
    )
  })
})
