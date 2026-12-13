// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { JsonStore } from '../services/storage'
import { WebSearchSettingsService, type StoredWebSearch } from './web-search-service'
import { DEFAULT_WEB_SEARCH } from './web-search-service'

const secrets = vi.hoisted(() => new Map<string, string>())
const VAULT = '$PI_HARNESS_VAULT_'
const PROVIDER_REFERENCE = /^prov-[A-Za-z0-9][A-Za-z0-9._+-]{0,127}-[0-9a-f]{8}$/
vi.mock('../security/secret-store', () => ({
  managedProviderApiKey: (id: string) => VAULT + Buffer.from(id).toString('hex'),
  managedProviderSecretId: (value?: string) => {
    if (!value?.startsWith(VAULT)) return null
    const encoded = value.slice(VAULT.length)
    if (!/^(?:[0-9a-f]{2}){14,142}$/.test(encoded)) return null
    const id = Buffer.from(encoded, 'hex').toString()
    return PROVIDER_REFERENCE.test(id) ? id : null
  },
  secretStore: {
    setSecret: async (id: string, value: string) => {
      secrets.set(id, value)
    },
    getSecret: async (id: string) => secrets.get(id) ?? null,
    getProviderSecret: async (id: string) => secrets.get(id) ?? null,
    removeSecret: async (id: string) => {
      secrets.delete(id)
    }
  }
}))

let temp: string, service: WebSearchSettingsService, file: string
beforeEach(async () => {
  secrets.clear()
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'harness-web-search-'))
  file = path.join(temp, 'web-search.json')
  service = new WebSearchSettingsService(new JsonStore<StoredWebSearch>(file, DEFAULT_WEB_SEARCH))
})
afterEach(async () => {
  await fs.rm(temp, { force: true, recursive: true })
})

describe('web search settings', () => {
  it('starts on the documented DeepSeek provider with nothing enabled', async () => {
    const settings = await service.settings()
    expect(settings).toMatchObject({ defaultProvider: 'deepseek', resultCount: 5, fetchContent: true })
    expect(settings.providers.deepseek).toEqual({
      enabled: false,
      endpoint: 'https://api.deepseek.com/v1/tools/search',
      keySource: 'none',
      hasKey: false
    })
    expect(settings.providers.bocha.enabled).toBe(false)
  })

  it('keeps credentials out of the settings file and reports them as saved', async () => {
    const saved = await service.save({
      defaultProvider: 'deepseek',
      resultCount: 8,
      fetchContent: false,
      providers: {
        deepseek: { enabled: true, apiKey: 'sk-fixture' }
      }
    })
    expect(saved.providers.deepseek).toMatchObject({ enabled: true, hasKey: true })
    expect(saved.resultCount).toBe(8)
    expect(saved.fetchContent).toBe(false)
    expect(secrets.get('web-search-deepseek')).toBe('sk-fixture')
    const text = await fs.readFile(file, 'utf8')
    expect(text).not.toContain('sk-fixture')
    expect(JSON.parse(text)).toEqual({
      defaultProvider: 'deepseek',
      resultCount: 8,
      fetchContent: false,
      providers: { deepseek: { enabled: true } }
    })
  })

  it('requires a key before a key-based provider can be enabled', async () => {
    await expect(
      service.save({
        defaultProvider: 'bocha',
        resultCount: 5,
        fetchContent: true,
        providers: { bocha: { enabled: true } }
      })
    ).rejects.toThrow('API key')
    expect(await service.settings()).toMatchObject({ resultCount: 5 })
  })

  it('lets a keyless provider such as Jina be enabled now that it answers through a proxy', async () => {    const saved = await service.save({
      defaultProvider: 'jina',
      resultCount: 5,
      fetchContent: true,
      providers: { jina: { enabled: true } }
    })
    expect(saved.providers.jina).toMatchObject({ enabled: true, keySource: 'none' })
    expect(saved.defaultProvider).toBe('jina')
  })

  it('saves one provider card without disturbing the others or the defaults', async () => {
    await service.save({
      defaultProvider: 'deepseek',
      resultCount: 8,
      fetchContent: false,
      providers: { deepseek: { enabled: true, apiKey: 'sk-fixture' } }
    })
    const saved = await service.save({
      defaultProvider: 'deepseek',
      resultCount: 8,
      fetchContent: false,
      providers: { duckduckgo: { enabled: true } }
    })
    expect(saved).toMatchObject({ defaultProvider: 'deepseek', resultCount: 8, fetchContent: false })
    expect(saved.providers.deepseek).toMatchObject({ enabled: true, keySource: 'stored' })
    expect(saved.providers.duckduckgo.enabled).toBe(true)
    expect(saved.providers.bocha.enabled).toBe(false)
  })

  it('stores a default that is not enabled yet, so the dropdown can be changed first', async () => {
    const saved = await service.save({
      defaultProvider: 'bocha',
      resultCount: 5,
      fetchContent: true,
      providers: {}
    })
    expect(saved.defaultProvider).toBe('bocha')
    expect(saved.providers.bocha.enabled).toBe(false)
  })

  it('rejects plain HTTP endpoints and reuses the default when an override is cleared', async () => {
    await expect(
      service.save({
        defaultProvider: 'tavily',
        resultCount: 5,
        fetchContent: true,
        providers: { tavily: { enabled: true, apiKey: 'tvly-fixture', endpoint: 'http://exa.test' } }
      })
    ).rejects.toThrow()
    const overridden = await service.save({
      defaultProvider: 'tavily',
      resultCount: 5,
      fetchContent: true,
      providers: {
        tavily: { enabled: true, apiKey: 'tvly-fixture', endpoint: 'https://proxy.test/search' }
      }
    })
    expect(overridden.providers.tavily.endpoint).toBe('https://proxy.test/search')
    const cleared = await service.save({
      defaultProvider: 'tavily',
      resultCount: 5,
      fetchContent: true,
      providers: { tavily: { enabled: true, endpoint: 'https://api.tavily.com/search' } }
    })
    expect(cleared.providers.tavily.endpoint).toBe('https://api.tavily.com/search')
    expect(JSON.parse(await fs.readFile(file, 'utf8')).providers.tavily).toEqual({ enabled: true })
  })

  it('removes a stored key when asked', async () => {
    await service.save({
      defaultProvider: 'deepseek',
      resultCount: 5,
      fetchContent: true,
      providers: { deepseek: { enabled: true, apiKey: 'sk-fixture' } }
    })
    const cleared = await service.save({
      defaultProvider: 'deepseek',
      resultCount: 5,
      fetchContent: true,
      providers: { deepseek: { enabled: false, clearKey: true } }
    })
    expect(cleared.providers.deepseek.hasKey).toBe(false)
    expect(secrets.has('web-search-deepseek')).toBe(false)
  })

  it('reuses the key of a directly configured DeepSeek model account', async () => {
    secrets.set('prov-deepseek-16a6c18a', 'sk-model-account')
    const direct = new WebSearchSettingsService(
      new JsonStore<StoredWebSearch>(file, DEFAULT_WEB_SEARCH),
      {
        read: async () => ({
          models: {
            providers: {
              deepseek: {
                baseUrl: 'https://api.deepseek.com',
                apiKey: VAULT + Buffer.from('prov-deepseek-16a6c18a').toString('hex')
              }
            }
          }
        })
      } as never
    )
    const settings = await direct.settings()
    expect(settings.providers.deepseek).toMatchObject({ hasKey: true, keySource: 'provider' })
    const saved = await direct.save({
      defaultProvider: 'deepseek',
      resultCount: 5,
      fetchContent: true,
      providers: { deepseek: { enabled: true } }
    })
    expect(saved.providers.deepseek).toMatchObject({ enabled: true, keySource: 'provider' })
    expect(secrets.has('web-search-deepseek')).toBe(false)
  })

  it('ignores a DeepSeek model behind a relay base URL', async () => {
    secrets.set('prov-deepseek-16a6c18a', 'sk-relay-account')
    const relay = new WebSearchSettingsService(
      new JsonStore<StoredWebSearch>(file, DEFAULT_WEB_SEARCH),
      {
        read: async () => ({
          models: {
            providers: {
              deepseek: {
                baseUrl: 'https://relay.example.com/v1',
                apiKey: VAULT + Buffer.from('prov-deepseek-16a6c18a').toString('hex')
              }
            }
          }
        })
      } as never
    )
    expect((await relay.settings()).providers.deepseek).toMatchObject({
      hasKey: false,
      keySource: 'none'
    })
    await expect(
      relay.save({
        defaultProvider: 'deepseek',
        resultCount: 5,
        fetchContent: true,
        providers: { deepseek: { enabled: true } }
      })
    ).rejects.toThrow('API key')
  })

  it('rejects an unknown provider id and unknown fields', async () => {
    await expect(
      service.save({
        defaultProvider: 'deepseek',
        resultCount: 5,
        fetchContent: true,
        providers: { unknown: { enabled: true } }
      } as never)
    ).rejects.toThrow()
    await expect(
      service.save({
        defaultProvider: 'deepseek',
        resultCount: 500,
        fetchContent: true,
        providers: {}
      })
    ).rejects.toThrow()
  })

  it('resolves the enabled default provider for a search call', async () => {
    expect(await service.resolved()).toBeNull()
    await service.save({
      defaultProvider: 'deepseek',
      resultCount: 7,
      fetchContent: false,
      providers: { deepseek: { enabled: true, apiKey: 'sk-fixture' } }
    })
    expect(await service.resolved()).toMatchObject({
      provider: expect.objectContaining({ id: 'deepseek' }),
      endpoint: 'https://api.deepseek.com/v1/tools/search',
      fetchEndpoint: 'https://api.deepseek.com/v1/tools/fetch',
      apiKey: 'sk-fixture',
      resultCount: 7,
      fetchContent: false
    })
  })

  it('hands the directly configured DeepSeek model key to the search call', async () => {
    secrets.set('prov-deepseek-16a6c18a', 'sk-model-account')
    const direct = new WebSearchSettingsService(
      new JsonStore<StoredWebSearch>(file, DEFAULT_WEB_SEARCH),
      {
        read: async () => ({
          models: {
            providers: {
              deepseek: {
                baseUrl: 'https://api.deepseek.com',
                apiKey: VAULT + Buffer.from('prov-deepseek-16a6c18a').toString('hex')
              }
            }
          }
        })
      } as never
    )
    await direct.save({
      defaultProvider: 'deepseek',
      resultCount: 5,
      fetchContent: true,
      providers: { deepseek: { enabled: true } }
    })
    expect((await direct.resolved())?.apiKey).toBe('sk-model-account')
  })
})
