import { app } from 'electron'
import path from 'node:path'
import type {
  WebSearchProviderId,
  WebSearchSaveInput,
  WebSearchSettings,
  WebSearchProviderState
} from '@shared/agent-settings/web-search'
import {
  DEEPSEEK_DIRECT_HOSTNAME,
  DEFAULT_WEB_SEARCH_PROVIDER,
  DEFAULT_WEB_SEARCH_RESULT_COUNT,
  WEB_SEARCH_MODEL_ACCOUNT_KEY,
  WEB_SEARCH_PROVIDERS,
  emptyWebSearchProviders,
  webSearchProviderIdSchema,
  webSearchProvider,
  webSearchSaveSchema
} from '@shared/agent-settings/web-search'
import { JsonStore } from '../services/storage'
import { managedProviderSecretId, secretStore } from '../security/secret-store'
import type { PiConfigService } from '../pi/config-service'
import { ConfigError } from '../services/errors'
import { log } from '../services/logger'

export interface StoredWebSearchProvider {
  enabled?: boolean
  endpoint?: string
}
/** Shape of userData/web-search.json. Credentials never live here. */
export interface StoredWebSearch {
  defaultProvider?: string
  resultCount?: number
  fetchContent?: boolean
  providers?: Record<string, StoredWebSearchProvider>
}

/** A provider ready to call: its declaration plus the settings that shape the request. */
export interface ResolvedWebSearch {
  provider: (typeof WEB_SEARCH_PROVIDERS)[number]
  endpoint: string
  fetchEndpoint?: string
  /** Null when the credential belongs to a model account Pi injects itself. */
  apiKey: string | null
  resultCount: number
  fetchContent: boolean
}

export const DEFAULT_WEB_SEARCH: StoredWebSearch = {
  defaultProvider: DEFAULT_WEB_SEARCH_PROVIDER,
  resultCount: DEFAULT_WEB_SEARCH_RESULT_COUNT,
  fetchContent: true,
  providers: {}
}

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

export class WebSearchSettingsService {
  constructor(
    private readonly store: JsonStore<StoredWebSearch> = new JsonStore(
      path.join(app.getPath('userData'), 'web-search.json'),
      DEFAULT_WEB_SEARCH
    ),
    /** Reader for the model accounts whose key may stand in for a search key. */
    private readonly config?: Pick<PiConfigService, 'read'>
  ) {}

  private credential(id: WebSearchProviderId): string {
    return `web-search-${id}`
  }

  /** The panel's own key for a provider, or null when only a model account could supply one. */
  private async storedKey(id: WebSearchProviderId): Promise<string | null> {
    try {
      return await secretStore.getSecret(this.credential(id), { strict: true })
    } catch (error) {
      log.config.warn(`web search credential unavailable for ${id}:`, error)
      return null
    }
  }

  /**
   * Everything a search call needs, resolved in Main. Callers never see a key
   * they did not ask for: an unenabled provider yields null rather than a probe.
   */
  async resolved(id?: WebSearchProviderId): Promise<ResolvedWebSearch | null> {
    const settings = await this.settings()
    const providerId = id ?? settings.defaultProvider
    const provider = webSearchProvider(providerId)
    const state = settings.providers[providerId]
    if (!state?.enabled) return null
    // The panel's own key wins; otherwise a directly configured model account lends its key.
    const apiKey =
      state.keySource === 'stored'
        ? await this.storedKey(providerId)
        : await this.modelAccountKey(providerId)
    return {
      provider,
      endpoint: state.endpoint,
      fetchEndpoint: provider.fetchEndpoint,
      apiKey,
      resultCount: settings.resultCount,
      fetchContent: settings.fetchContent
    }
  }

  /** A credential slot can only be read while the provider still exists. */
  private async hasStoredKey(id: WebSearchProviderId): Promise<boolean> {
    try {
      return Boolean(await secretStore.getSecret(this.credential(id), { strict: true }))
    } catch (error) {
      log.config.warn(`web search credential unavailable for ${id}:`, error)
      return false
    }
  }

  /** True only when Pi is pointed straight at the vendor, not at a relay base URL. */
  private isDirectDeepSeek(baseUrl: string): boolean {
    try {
      return new URL(baseUrl).hostname.toLowerCase() === DEEPSEEK_DIRECT_HOSTNAME
    } catch {
      return false
    }
  }

  /** Resolve a stored Pi credential to its plaintext, or null when it cannot be used. */
  private async resolves(raw: string, baseUrl: string): Promise<string | null> {
    const value = raw.trim()
    if (!value) return null
    const managed = managedProviderSecretId(value)
    if (managed)
      return baseUrl
        ? await secretStore.getProviderSecret(managed, baseUrl, true).catch(() => null)
        : null
    const keychain = /-s\s+"pi-harness-([^"]+)"/.exec(value)
    if (value.startsWith('!') && keychain)
      return await secretStore.getSecret(keychain[1], { strict: true }).catch(() => null)
    const env = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(value)
    if (env) return process.env[env[1]] ?? null
    // Unresolvable commands and unknown references cannot be verified as usable.
    if (value.startsWith('!') || value.startsWith('$')) return null
    return value
  }

  /** A directly configured DeepSeek model account, if one exists with a usable key. */
  private async modelAccountKey(id: WebSearchProviderId): Promise<string | null> {
    const vendor = WEB_SEARCH_MODEL_ACCOUNT_KEY[id]
    if (!vendor || !this.config) return null
    try {
      const { models } = await this.config.read()
      for (const [provider, entry] of Object.entries(models.providers ?? {})) {
        const baseUrl = typeof entry?.baseUrl === 'string' ? entry.baseUrl.trim() : ''
        // Any provider dialing the vendor host directly counts, whatever its id is.
        const direct = baseUrl ? this.isDirectDeepSeek(baseUrl) : provider === vendor
        if (!direct) continue
        if (typeof entry?.apiKey !== 'string') continue
        const key = await this.resolves(entry.apiKey, baseUrl)
        if (key) return key
      }
    } catch (error) {
      log.config.warn(`unable to read the ${vendor} model account key:`, error)
    }
    return null
  }

  private async keySource(id: WebSearchProviderId): Promise<WebSearchProviderState['keySource']> {
    if (await this.hasStoredKey(id)) return 'stored'
    if (await this.modelAccountKey(id)) return 'provider'
    return 'none'
  }

  private endpoint(id: WebSearchProviderId, stored: unknown): string {
    const provider = webSearchProvider(id)
    const override = object(stored).endpoint
    return typeof override === 'string' && override.startsWith('https://')
      ? override
      : provider.endpoint
  }

  async settings(): Promise<WebSearchSettings> {
    const stored = await this.store.read()
    const storedProviders = object(stored.providers)
    const providers = emptyWebSearchProviders()
    for (const provider of WEB_SEARCH_PROVIDERS) {
      const entry = object(storedProviders[provider.id])
      const keySource = await this.keySource(provider.id)
      const state: WebSearchProviderState = {
        enabled: entry.enabled === true,
        endpoint: this.endpoint(provider.id, entry),
        keySource,
        hasKey: keySource !== 'none'
      }
      providers[provider.id] = state
    }
    return {
      defaultProvider: webSearchProviderIdSchema.catch(DEFAULT_WEB_SEARCH_PROVIDER).parse(
        stored.defaultProvider
      ),
      resultCount:
        typeof stored.resultCount === 'number' &&
        Number.isInteger(stored.resultCount) &&
        stored.resultCount >= 1
          ? stored.resultCount
          : DEFAULT_WEB_SEARCH_RESULT_COUNT,
      fetchContent: stored.fetchContent !== false,
      providers
    }
  }

  async save(input: WebSearchSaveInput): Promise<WebSearchSettings> {
    const parsed = webSearchSaveSchema.parse(input)
    const stored = await this.store.read()
    const providers: Record<string, StoredWebSearchProvider> = {}
    for (const [key, value] of Object.entries(object(stored.providers))) {
      const entry = object(value)
      providers[key] = {
        ...(entry.enabled === true ? { enabled: true } : {}),
        ...(typeof entry.endpoint === 'string' ? { endpoint: entry.endpoint } : {})
      }
    }
    for (const [rawId, entry] of Object.entries(parsed.providers)) {
      const id = webSearchProviderIdSchema.parse(rawId)
      if (!entry) continue
      const provider = webSearchProvider(id)
      if (
        entry.enabled &&
        provider.requiresKey &&
        !entry.apiKey &&
        (await this.keySource(id)) === 'none'
      )
        throw new ConfigError(`Add an API key before enabling ${provider.id}.`)
      const next: StoredWebSearchProvider = { ...object(providers[id]) }
      next.enabled = entry.enabled
      const requested = entry.endpoint ?? ''
      const effective = requested && requested !== provider.endpoint ? requested : ''
      if (effective) next.endpoint = effective
      else delete next.endpoint
      // Keep the file readable: untouched defaults stay out of it.
      if (!next.enabled && !next.endpoint) delete providers[id]
      else providers[id] = next
      if (entry.apiKey)
        await secretStore.setSecret(this.credential(id), entry.apiKey, { strict: true })
      else if (entry.clearKey) await secretStore.removeSecret(this.credential(id), { strict: false })
    }
    await this.store.write({
      defaultProvider: parsed.defaultProvider,
      resultCount: parsed.resultCount,
      fetchContent: parsed.fetchContent,
      providers
    })
    return this.settings()
  }
}
