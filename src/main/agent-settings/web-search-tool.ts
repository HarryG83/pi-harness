/**
 * Web search tools for the agent runtime.
 *
 * Ported from ttttmr/pi-web-search's DeepSeek REST pair (`/v1/tools/search` and
 * `/v1/tools/fetch`) and extended with Bocha, whose response shape was verified
 * against its published API contract. Both providers answer from their own index
 * with no model completion, so a search costs one request and returns ranked hits.
 *
 * Providers with an unverified contract are rejected explicitly instead of being
 * probed with a guessed body: a wrong shape would surface as a confusing empty
 * result rather than a clear error.
 */

import { Type } from 'typebox'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import type { WebSearchProvider, WebSearchProviderId } from '@shared/agent-settings/web-search'
import type { ResolvedWebSearch } from './web-search-service'

const MAX_URLS = 20
const SNIPPET_LIMIT = 2000
const FETCH_CONTENT_LIMIT = 8000

/** Providers this build can actually call, with the transport each one needs. */
export interface VerifiedProvider {
  /** Builds the search request; `query` and `count` come from the tool call. */
  search(
    target: RequestTarget,
    query: string,
    count: number,
    signal?: AbortSignal
  ): Promise<SearchHit[]>
  /** Page retrieval, when the provider offers one. */
  fetchPage?(target: RequestTarget, url: string, signal?: AbortSignal): Promise<FetchedPage>
}

export interface RequestTarget {
  provider: WebSearchProvider
  /** Search endpoint, possibly a user override. */
  endpoint: string
  fetchEndpoint?: string
  apiKey: string | null
}

export interface SearchHit {
  title: string
  url: string
  /** Model-facing text: a summary when the provider supplies one. */
  text?: string
  siteName?: string
  publishedAt?: string
  raw?: unknown
}

export interface FetchedPage {
  url: string
  ok: boolean
  title?: string
  content?: string
  status?: string
}

const firstNonEmpty = (...values: Array<string | null | undefined>): string => {
  for (const value of values) {
    const trimmed = typeof value === 'string' ? value.trim() : ''
    if (trimmed) return trimmed
  }
  return ''
}

export function titleFromUrl(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.pathname.split('/').filter(Boolean).pop() || parsed.hostname || url
  } catch {
    return url
  }
}

/** Drops tracking parameters so the same page is not listed twice. */
export function normalizeSearchUrl(url: string): string {
  try {
    const parsed = new URL(url)
    parsed.hash = ''
    const youtube = /(^|\.)(youtube\.com|youtu\.be)$/i.test(parsed.hostname)
    if (!youtube) {
      for (const name of [...parsed.searchParams.keys()]) {
        const lower = name.toLowerCase()
        if (lower.startsWith('utm_') || ['ref', 'lang', 'api-mode'].includes(lower))
          parsed.searchParams.delete(name)
      }
    }
    const query = parsed.searchParams.toString()
    parsed.search = query ? `?${query}` : ''
    return parsed.toString()
  } catch {
    return url
  }
}

/** Binary and archive targets a search engine should never have surfaced. */
export function isJunkSearchUrl(url: string | undefined): boolean {
  if (!url) return true
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return true
    const path = decodeURIComponent(parsed.pathname).toLowerCase()
    const suffixes = [
      '.gz', '.zip', '.tgz', '.tar', '.woff', '.woff2', '.ttf', '.otf', '.eot',
      '.webm', '.mp4', '.mp3', '.wav', '.eps', '.sql', '.csv', '.xls', '.xlsx'
    ]
    if (suffixes.some((suffix) => path.endsWith(suffix))) return true
    return path === '/%' || path.endsWith('/%')
  } catch {
    return true
  }
}

/** Ordered, de-duplicated, junk-free hits; providers may repeat a URL. */
export function sanitizeHits(hits: SearchHit[]): SearchHit[] {
  const seen = new Set<string>()
  const clean: SearchHit[] = []
  for (const hit of hits) {
    if (!hit?.url) continue
    const url = normalizeSearchUrl(hit.url)
    if (isJunkSearchUrl(url) || seen.has(url)) continue
    seen.add(url)
    clean.push({ ...hit, url, title: hit.title || titleFromUrl(url) })
  }
  return clean
}

const truncate = (text: string | undefined, limit: number): string => {
  const trimmed = (text || '').trim()
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed
}

/** Provider errors share OpenAI's `{ error: { message, code } }` envelope. */
async function httpError(response: Response, label: string): Promise<Error> {
  const text = await response.text().catch(() => '')
  let message = ''
  try {
    const parsed = JSON.parse(text)
    message = parsed?.error?.message || parsed?.message || ''
  } catch {
    // Fall back to the raw body below.
  }
  const detail = firstNonEmpty(message, text.trim(), response.statusText)
  if (response.status === 401)
    return new Error(`Web search credentials were rejected. Re-enter the API key in Settings.`)
  if (response.status === 402)
    return new Error(`Web search failed: insufficient account balance for this provider.`)
  if (response.status === 403)
    return new Error(`Web search was rejected by the provider's security policy: ${detail}`)
  if (response.status === 429)
    return new Error(`Web search rate limit exceeded. Wait and retry: ${detail}`)
  return new Error(`${label} error (${response.status}): ${detail}`)
}

async function postJson<T>(
  url: string,
  body: unknown,
  headers: Record<string, string>,
  label: string,
  signal?: AbortSignal
): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
    body: JSON.stringify(body),
    signal
  })
  if (!response.ok) throw await httpError(response, label)
  return (await response.json()) as T
}

const bearer = (target: RequestTarget): Record<string, string> =>
  target.apiKey ? { Authorization: `Bearer ${target.apiKey}` } : {}

/**
 * DeepSeek serves its API, and its search tools, from one host. A configured
 * relay must keep its origin: sending its credentials to api.deepseek.com would
 * both fail and leak them, so only the API suffix is stripped.
 */
export function resolveApiRoot(endpoint: string): string {
  return endpoint
    .replace(/\/+$/, '')
    .replace(/\/v1\/tools\/(?:search|fetch)$/i, '')
    .replace(/\/(?:anthropic|v\d+)(?:\/v\d+)?$/i, '')
}

const DEEPSEEK_PATH = '/v1/tools/search'
const DEEPSEEK_FETCH = '/v1/tools/fetch'

interface DeepSeekHit {
  title?: string
  url?: string
  snippet?: string
  summary?: string
  site_name?: string | null
  date?: string | null
}

/** Bocha documents `webPages.value[]`; the top level also carries a `data` wrapper. */
interface BochaResponse {
  webPages?: { value?: BochaHit[] }
  data?: { webPages?: { value?: BochaHit[] } }
}
interface BochaHit {
  name?: string
  url?: string
  snippet?: string
  summary?: string
  siteName?: string
  datePublished?: string
}

interface FetchPayload {
  title?: string
  content?: string
}

/** Wraps page retrieval so one dead URL cannot fail the whole call. */
async function fetchOne(
  target: RequestTarget,
  url: string,
  signal?: AbortSignal
): Promise<FetchedPage> {
  try {
    if (!target.fetchEndpoint)
      return { url, ok: false, status: 'This provider has no page retrieval endpoint.' }
    const data = await postJson<FetchPayload>(
      target.fetchEndpoint,
      { url },
      bearer(target),
      'Web fetch',
      signal
    )
    const content = truncate(data?.content, FETCH_CONTENT_LIMIT)
    if (!content) return { url, ok: false, status: 'No extractable Markdown content.' }
    return { url, ok: true, title: data.title || undefined, content }
  } catch (error) {
    return { url, ok: false, status: error instanceof Error ? error.message : String(error) }
  }
}

const deepseek: VerifiedProvider = {
  async search(target, query, count, signal) {
    const root = resolveApiRoot(target.endpoint)
    // need_content=false: `content` is the whole page, which would swamp the
    // tool result. Requested URLs are fetched through the fetch endpoint instead.
    const data = await postJson<{ results?: DeepSeekHit[] }>(
      `${root}${DEEPSEEK_PATH}`,
      { query, count, need_content: false },
      bearer(target),
      'Web search',
      signal
    )
    return (data?.results ?? [])
      .filter((hit): hit is DeepSeekHit & { url: string } =>
        Boolean(hit && typeof hit.url === 'string' && hit.url)
      )
      .map((hit) => ({
        title: hit.title || titleFromUrl(hit.url),
        url: hit.url,
        // `summary` supersedes `snippet`: DeepSeek documents it as the model-facing text.
        text: truncate(firstNonEmpty(hit.summary, hit.snippet), SNIPPET_LIMIT) || undefined,
        siteName: hit.site_name || undefined,
        publishedAt: hit.date || undefined,
        raw: hit
      }))
  },
  async fetchPage(target, url, signal) {
    return fetchOne({ ...target, fetchEndpoint: `${resolveApiRoot(target.endpoint)}${DEEPSEEK_FETCH}` }, url, signal)
  }
}

const bocha: VerifiedProvider = {
  async search(target, query, count, signal) {
    const data = await postJson<BochaResponse>(
      target.endpoint,
      { query, count, summary: true },
      bearer(target),
      'Web search',
      signal
    )
    const values = data?.webPages?.value ?? data?.data?.webPages?.value ?? []
    return values
      .filter((hit): hit is BochaHit & { url: string } =>
        Boolean(hit && typeof hit.url === 'string' && hit.url)
      )
      .map((hit) => ({
        title: hit.name || titleFromUrl(hit.url),
        url: hit.url,
        text: truncate(firstNonEmpty(hit.summary, hit.snippet), SNIPPET_LIMIT) || undefined,
        siteName: hit.siteName || undefined,
        publishedAt: hit.datePublished || undefined,
        raw: hit
      }))
  }
}

/** Bocha has a search endpoint only, so harness_url_context stays unavailable there. */
export const VERIFIED_PROVIDERS: Partial<Record<WebSearchProviderId, VerifiedProvider>> = {
  deepseek,
  bocha
}

export function verifiedProvider(id: WebSearchProviderId): VerifiedProvider | null {
  return VERIFIED_PROVIDERS[id] ?? null
}

/** Providers that exist in the panel but have no verified transport in this build. */
export function unsupportedProviderMessage(id: WebSearchProviderId): string {
  return `Web search is not wired for "${id}" yet. Enable DeepSeek or Bocha in Settings.`
}

function formatHits(query: string, hits: SearchHit[], providerId: string): string {
  const lines = [`Search results for "${query}" via ${providerId}:`]
  if (!hits.length) {
    lines.push('No results found.')
    return lines.join('\n')
  }
  hits.forEach((hit, index) => {
    lines.push('', `## ${index + 1}. ${hit.title}`, hit.url)
    const meta = [hit.siteName, hit.publishedAt].filter(Boolean).join(' · ')
    if (meta) lines.push(meta)
    // A blank line keeps a Markdown heading inside the text from being swallowed.
    if (hit.text) lines.push('', hit.text)
  })
  return lines.join('\n')
}

export interface WebSearchToolsOptions {
  /** Resolves the enabled provider and its credentials, or null when none is usable. */
  target: () => Promise<ResolvedWebSearch | null>
}

const textResult = (text: string, details: Record<string, unknown> = {}) => ({
  content: [{ type: 'text' as const, text }],
  details
})

export function webSearchTools(options: WebSearchToolsOptions): ToolDefinition[] {
  const resolve = async (): Promise<ResolvedWebSearch> => {
    const resolved = await options.target()
    if (!resolved)
      throw new Error(
        'No web search provider is enabled. Enable one in Settings → Agent → Web search.'
      )
    return resolved
  }

  const tools: ToolDefinition[] = [
    {
      name: 'harness_web_search',
      label: 'Web search',
      description:
        'Search the web for current information using the provider enabled in Settings (DeepSeek or Bocha). Returns ranked results with titles, URLs and summaries. Cite the URLs you use.',
      promptSnippet: 'Search the web for current, external information.',
      parameters: Type.Object(
        {
          query: Type.String({ minLength: 1, maxLength: 2000 }),
          urls: Type.Optional(
            Type.Array(Type.String(), {
              description: 'Additional URLs to analyze alongside the search (up to 20)',
              maxItems: MAX_URLS
            })
          )
        },
        { additionalProperties: false }
      ),
      execute: async (
        _id: string,
        params: { query: string; urls?: string[] },
        signal?: AbortSignal
      ) => {
        signal?.throwIfAborted()
        const resolved = await resolve()
        const provider = verifiedProvider(resolved.provider.id)
        if (!provider) throw new Error(unsupportedProviderMessage(resolved.provider.id))
        const target: RequestTarget = resolved
        const urls = (params.urls ?? []).slice(0, MAX_URLS)
        const raw = await provider.search(target, params.query, resolved.resultCount, signal)
        signal?.throwIfAborted()
        const hits = sanitizeHits(raw)
        const sections = [formatHits(params.query, hits, resolved.provider.id)]

        // Retrieval only runs for a provider that can fetch and only when the
        // panel asked for page text; the same cap the panel exposes applies.
        if (urls.length && provider.fetchPage) {
          if (!resolved.fetchContent) {
            sections.push(
              '',
              `Skipped ${urls.length} URL(s): "Return page text" is off in Settings.`
            )
          } else {
            const pages = await Promise.all(
              urls.map((url) => provider.fetchPage!(target, url, signal))
            )
            signal?.throwIfAborted()
            for (const page of pages) {
              if (!page.ok) {
                sections.push('', `## Fetch failed: ${page.url}`, page.status ?? 'Unknown error')
                continue
              }
              sections.push(
                '',
                `## Fetched: ${page.title || page.url}`,
                page.url,
                '',
                page.content ?? ''
              )
            }
          }
        } else if (urls.length) {
          sections.push(
            '',
            `Skipped ${urls.length} URL(s): ${resolved.provider.id} has no page retrieval endpoint.`
          )
        }

        return textResult(sections.join('\n'), {
          provider: resolved.provider.id,
          query: params.query,
          resultCount: hits.length,
          sources: hits.map((hit) => ({ title: hit.title, url: hit.url }))
        })
      }
    },
    {
      name: 'harness_url_context',
      label: 'URL context',
      description:
        'Retrieve the readable text of up to 20 public web pages using the enabled provider. Use when a specific URL must be read rather than searched for.',
      promptSnippet: 'Read the contents of specific URLs.',
      parameters: Type.Object(
        {
          urls: Type.Array(Type.String(), {
            description: 'URLs to retrieve (up to 20)',
            minItems: 1,
            maxItems: MAX_URLS
          })
        },
        { additionalProperties: false }
      ),
      execute: async (_id: string, params: { urls: string[] }, signal?: AbortSignal) => {
        signal?.throwIfAborted()
        const resolved = await resolve()
        const provider = verifiedProvider(resolved.provider.id)
        if (!provider) throw new Error(unsupportedProviderMessage(resolved.provider.id))
        if (!provider.fetchPage)
          throw new Error(
            `${resolved.provider.id} has no page retrieval endpoint. Enable DeepSeek for harness_url_context.`
          )
        if (!resolved.fetchContent)
          throw new Error(
            '"Return page text" is off in Settings → Agent → Web search, so pages cannot be read.'
          )
        const target: RequestTarget = resolved
        const urls = params.urls.slice(0, MAX_URLS)
        const pages = await Promise.all(urls.map((url) => provider.fetchPage!(target, url, signal)))
        signal?.throwIfAborted()

        const sections = [`Retrieved ${pages.filter((page) => page.ok).length}/${urls.length} URL(s):`]
        for (const page of pages) {
          if (!page.ok) {
            sections.push('', `## Failed: ${page.url}`, page.status ?? 'Unknown error')
            continue
          }
          sections.push('', `## ${page.title || page.url}`, page.url, '', page.content ?? '')
        }
        return textResult(sections.join('\n'), {
          provider: resolved.provider.id,
          retrieved: pages.filter((page) => page.ok).map((page) => page.url),
          failed: pages.filter((page) => !page.ok).map((page) => ({ url: page.url, status: page.status }))
        })
      }
    }
  ]
  return tools
}
