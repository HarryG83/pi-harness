import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { i18n } from '@renderer/i18n'
import type { WebSearchSettings as WebSearchSettingsState } from '@shared/agent-settings/web-search'
import { emptyWebSearchProviders } from '@shared/agent-settings/web-search'
import WebSearchSettings from './WebSearchSettings.vue'

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
  openExternal: vi.fn()
}))
vi.mock('@renderer/composables/useApi', () => ({
  getApi: () => ({
    agentSettings: { webSearch: { get: mocks.get, save: mocks.save } },
    system: { openExternal: mocks.openExternal }
  })
}))

function fixture(overrides: Partial<WebSearchSettingsState> = {}): WebSearchSettingsState {
  return {
    defaultProvider: 'deepseek',
    resultCount: 5,
    fetchContent: true,
    providers: emptyWebSearchProviders(),
    ...overrides
  }
}

let wrapper: VueWrapper | undefined
beforeEach(() => {
  vi.clearAllMocks()
  i18n.global.locale.value = 'en-US'
  mocks.get.mockResolvedValue(fixture())
  mocks.save.mockImplementation(async (input: unknown) => ({ ...fixture(), input }))
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

async function render(settings = fixture()) {
  mocks.get.mockResolvedValue(settings)
  wrapper = mount(WebSearchSettings, { global: { plugins: [i18n] } })
  await flushPromises()
  return wrapper
}

describe('web search settings', () => {
  it('lists every documented provider with its measured reachability', async () => {
    const view = await render()
    for (const id of ['deepseek', 'bocha', 'tavily', 'serper', 'exa', 'firecrawl', 'serpapi', 'jina', 'google-cse', 'duckduckgo']) {
      expect(view.find(`[data-testid="web-search-provider-${id}"]`).exists()).toBe(true)
    }
    expect(view.text()).toContain('DeepSeek web search')
    expect(view.text()).toContain('Reachable overseas')
    expect(view.text()).not.toContain('Unreachable in China')
    expect(view.get('[aria-label="Enabled jina"]').attributes('disabled')).toBeUndefined()
    expect(view.get('[aria-label="Enabled deepseek"]').attributes('disabled')).toBeUndefined()
  })

  it('saves one provider from its own card and nothing else', async () => {
    const view = await render()
    const card = view.get('[data-testid="web-search-provider-deepseek"]')
    await view.get('[aria-label="Enabled deepseek"]').trigger('click')
    await card.get('input[type="password"]').setValue('sk-fixture')
    await card.get('input[type="url"]').setValue('https://proxy.test/search')
    await card.get('[aria-label="Save DeepSeek web search"]').trigger('click')
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledWith({
      defaultProvider: 'deepseek',
      resultCount: 5,
      fetchContent: true,
      providers: {
        deepseek: {
          enabled: true,
          endpoint: 'https://proxy.test/search',
          apiKey: 'sk-fixture'
        }
      }
    })
    expect(view.text()).toContain('Changes saved')
  })

  it('saves the default choice straight from the dropdown', async () => {
    const view = await render()
    await view.get('select').setValue('bocha')
    await view.get('form').trigger('submit')
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledWith({
      defaultProvider: 'bocha',
      resultCount: 5,
      fetchContent: true,
      providers: {}
    })
    expect(view.text()).toContain('Changes saved')
  })

  it('saves each provider on its own card and keeps no shared save button', async () => {
    const view = await render()
    const labels = view.findAll('button').map((item) => item.attributes('aria-label') ?? item.text())
    expect(labels).not.toContain('Use as default')
    expect(labels).toContain('Save search defaults')
    for (const name of ['Bocha', 'Tavily', 'DuckDuckGo', 'Jina Reader'])
      expect(labels).toContain(`Save ${name}`)
    // Only the defaults card is still a form; the list has no bottom save action.
    expect(view.findAll('form')).toHaveLength(1)
    expect(view.findAll('[data-testid^="web-search-provider-"]')).toHaveLength(10)
  })

  it('rejects an endpoint that is not HTTPS before calling Main', async () => {
    const view = await render()
    const bocha = view.get('[data-testid="web-search-provider-bocha"]')
    await bocha.get('input[type="url"]').setValue('http://api.bochaai.com/v1/web-search')
    await bocha.get('[aria-label="Save Bocha"]').trigger('click')
    await flushPromises()
    expect(mocks.save).not.toHaveBeenCalled()
    expect(view.text()).toContain('Use an HTTPS endpoint')
  })

  it('keeps a saved key when the field is left empty', async () => {
    const settings = fixture()
    settings.providers.deepseek = {
      enabled: true,
      endpoint: settings.providers.deepseek.endpoint,
      keySource: 'stored',
      hasKey: true
    }
    const view = await render(settings)
    const card = view.get('[data-testid="web-search-provider-deepseek"]')
    expect(card.get('input[type="password"]').attributes('placeholder')).toContain('A key is saved')
    await card.get('[aria-label="Save DeepSeek web search"]').trigger('click')
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledWith({
      defaultProvider: 'deepseek',
      resultCount: 5,
      fetchContent: true,
      providers: { deepseek: { enabled: true } }
    })
  })

  it('enables DeepSeek on the model account key without asking for another one', async () => {
    const settings = fixture()
    settings.providers.deepseek = {
      enabled: false,
      endpoint: settings.providers.deepseek.endpoint,
      keySource: 'provider',
      hasKey: true
    }
    const view = await render(settings)
    const card = view.get('[data-testid="web-search-provider-deepseek"]')
    expect(card.get('input[type="password"]').attributes('placeholder')).toBe(
      'Uses the DeepSeek model API key'
    )
    expect(card.text()).toContain('Uses the DeepSeek model API key')
    expect(card.text()).not.toContain('Remove saved key')
    await view.get('[aria-label="Enabled deepseek"]').trigger('click')
    await card.get('[aria-label="Save DeepSeek web search"]').trigger('click')
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({
        providers: expect.objectContaining({ deepseek: { enabled: true } })
      })
    )
  })

  it('lets DuckDuckGo be enabled without a key', async () => {
    const view = await render()
    expect(view.text()).toContain('Reachable overseas')
    const duck = view.get('[data-testid="web-search-provider-duckduckgo"]')
    expect((duck.get('input[type="url"]').element as HTMLInputElement).value).toBe(
      'https://html.duckduckgo.com/html/'
    )
    expect(duck.get('[aria-label="Enabled duckduckgo"]').attributes('disabled')).toBeUndefined()
    await view.get('[aria-label="Enabled duckduckgo"]').trigger('click')
    await duck.get('[aria-label="Save DuckDuckGo"]').trigger('click')
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledWith({
      defaultProvider: 'deepseek',
      resultCount: 5,
      fetchContent: true,
      providers: { duckduckgo: { enabled: true } }
    })
  })
})
