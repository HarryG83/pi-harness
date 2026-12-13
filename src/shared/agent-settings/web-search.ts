import { z } from 'zod'

/**
 * Web search providers the agent can call. Technical facts (endpoint, auth header,
 * documented reachability from mainland China) live here so Main and the renderer
 * agree; user-facing wording stays in i18n under `agentSettings.webSearch`.
 */
export const WEB_SEARCH_PROVIDER_IDS = [
  'deepseek',
  'bocha',
  'tavily',
  'serper',
  'exa',
  'firecrawl',
  'serpapi',
  'jina',
  'google-cse',
  'duckduckgo'
] as const
export type WebSearchProviderId = (typeof WEB_SEARCH_PROVIDER_IDS)[number]

export interface WebSearchProvider {
  id: WebSearchProviderId
  kind: 'search' | 'fetch' | 'search-fetch'
  /** Default search endpoint. Empty when the provider has no search API. */
  endpoint: string
  /** Documented page-extraction endpoint, when the provider has one. */
  fetchEndpoint?: string
  requiresKey: boolean
  /** Environment variable the provider's own docs use for its key. */
  keyEnv: string
  /** `overseas` means reachable on the open internet but normally proxied from mainland China. */
  reachability: 'stable' | 'reachable' | 'overseas'
  docs: string
}

export const WEB_SEARCH_PROVIDERS: readonly WebSearchProvider[] = [
  {
    id: 'deepseek',
    kind: 'search-fetch',
    endpoint: 'https://api.deepseek.com/v1/tools/search',
    fetchEndpoint: 'https://api.deepseek.com/v1/tools/fetch',
    requiresKey: true,
    keyEnv: 'DEEPSEEK_API_KEY',
    reachability: 'stable',
    docs: 'https://api-docs.deepseek.com/zh-cn/guides/search/'
  },
  {
    id: 'bocha',
    kind: 'search',
    endpoint: 'https://api.bochaai.com/v1/web-search',
    requiresKey: true,
    keyEnv: 'BOCHA_API_KEY',
    reachability: 'stable',
    docs: 'https://open.bochaai.com'
  },
  {
    id: 'tavily',
    kind: 'search-fetch',
    endpoint: 'https://api.tavily.com/search',
    fetchEndpoint: 'https://api.tavily.com/extract',
    requiresKey: true,
    keyEnv: 'TAVILY_API_KEY',
    reachability: 'overseas',
    docs: 'https://docs.tavily.com'
  },
  {
    id: 'serper',
    kind: 'search',
    endpoint: 'https://google.serper.dev/search',
    requiresKey: true,
    keyEnv: 'SERPER_API_KEY',
    reachability: 'reachable',
    docs: 'https://serper.dev'
  },
  {
    id: 'exa',
    kind: 'search-fetch',
    endpoint: 'https://api.exa.ai/search',
    fetchEndpoint: 'https://api.exa.ai/contents',
    requiresKey: true,
    keyEnv: 'EXA_API_KEY',
    reachability: 'reachable',
    docs: 'https://docs.exa.ai'
  },
  {
    id: 'firecrawl',
    kind: 'fetch',
    endpoint: '',
    fetchEndpoint: 'https://api.firecrawl.dev/v2/scrape',
    requiresKey: true,
    keyEnv: 'FIRECRAWL_API_KEY',
    reachability: 'reachable',
    docs: 'https://docs.firecrawl.dev'
  },
  {
    id: 'serpapi',
    kind: 'search',
    endpoint: 'https://serpapi.com/search.json',
    requiresKey: true,
    keyEnv: 'SERPAPI_API_KEY',
    reachability: 'reachable',
    docs: 'https://serpapi.com/docs'
  },
  {
    id: 'jina',
    kind: 'fetch',
    endpoint: '',
    fetchEndpoint: 'https://r.jina.ai/',
    requiresKey: false,
    keyEnv: 'JINA_API_KEY',
    reachability: 'overseas',
    docs: 'https://jina.ai/reader'
  },
  {
    id: 'google-cse',
    kind: 'search',
    endpoint: 'https://www.googleapis.com/customsearch/v1',
    requiresKey: true,
    keyEnv: 'GOOGLE_CSE_API_KEY',
    reachability: 'overseas',
    docs: 'https://developers.google.com/custom-search/v1/overview'
  },
  {
    id: 'duckduckgo',
    kind: 'search',
    // No official web search API: the HTML endpoint returns result pages without a key.
    endpoint: 'https://html.duckduckgo.com/html/',
    requiresKey: false,
    keyEnv: '',
    reachability: 'overseas',
    docs: 'https://duckduckgo.com/api'
  }
]

/** Provider the panel starts on: documented Chinese search API with a stable mainland endpoint. */
export const DEFAULT_WEB_SEARCH_PROVIDER: WebSearchProviderId = 'deepseek'
export const DEFAULT_WEB_SEARCH_RESULT_COUNT = 5
export const MAX_WEB_SEARCH_RESULT_COUNT = 50

/** DeepSeek Search passes these operators through to its engine verbatim. */
export const WEB_SEARCH_SYNTAX_OPERATORS = [
  'site:',
  '-site:',
  '-',
  '-"…"',
  '"…"',
  'lang:',
  'after:',
  'before:'
] as const

export const webSearchProviderIdSchema = z.enum(WEB_SEARCH_PROVIDER_IDS)

const webSearchEndpoint = z
  .string()
  .max(2048)
  .url()
  .refine((value) => {
    const url = new URL(value)
    return (
      !url.username &&
      !url.password &&
      !url.hash &&
      url.protocol === 'https:' &&
      !value.endsWith('?')
    )
  }, 'Use an HTTPS endpoint without credentials or query parameters.')

export const webSearchProviderInputSchema = z
  .strictObject({
    enabled: z.boolean(),
    endpoint: webSearchEndpoint.optional(),
    apiKey: z.string().min(1).max(8192).optional(),
    clearKey: z.boolean().optional()
  })
  .refine((value) => !(value.apiKey && value.clearKey), 'Choose a new key or clear the saved one.')
export type WebSearchProviderInput = z.infer<typeof webSearchProviderInputSchema>

export const webSearchSaveSchema = z.strictObject({
  defaultProvider: webSearchProviderIdSchema,
  resultCount: z.number().int().min(1).max(MAX_WEB_SEARCH_RESULT_COUNT),
  fetchContent: z.boolean(),
  providers: z.partialRecord(webSearchProviderIdSchema, webSearchProviderInputSchema)
})
export type WebSearchSaveInput = z.infer<typeof webSearchSaveSchema>

export interface WebSearchProviderState {
  enabled: boolean
  /** Effective endpoint: the stored override, or the provider default. */
  endpoint: string
  /** `stored` is the panel's own key, `provider` a key borrowed from a model account. */
  keySource: 'stored' | 'provider' | 'none'
  hasKey: boolean
}

export interface WebSearchSettings {
  defaultProvider: WebSearchProviderId
  resultCount: number
  fetchContent: boolean
  providers: Record<WebSearchProviderId, WebSearchProviderState>
}

/** DeepSeek serves its API (and its search tools) from this host; anything else is a relay. */
export const DEEPSEEK_DIRECT_HOSTNAME = 'api.deepseek.com'

/**
 * Search providers that may reuse the API key of a directly configured model account
 * of the same vendor instead of asking for a second credential.
 */
export const WEB_SEARCH_MODEL_ACCOUNT_KEY: Partial<Record<WebSearchProviderId, string>> = {
  deepseek: 'deepseek'
}

export function webSearchProvider(id: WebSearchProviderId): WebSearchProvider {
  const provider = WEB_SEARCH_PROVIDERS.find((entry) => entry.id === id)
  if (!provider) throw new Error(`Unknown web search provider: ${id}`)
  return provider
}

/** Fresh state for every provider: disabled, default endpoint, no credential. */
export function emptyWebSearchProviders(): Record<WebSearchProviderId, WebSearchProviderState> {
  return Object.fromEntries(
    WEB_SEARCH_PROVIDERS.map((provider) => [
      provider.id,
      { enabled: false, endpoint: provider.endpoint, keySource: 'none', hasKey: false }
    ])
  ) as Record<WebSearchProviderId, WebSearchProviderState>
}
