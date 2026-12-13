// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResolvedWebSearch } from './web-search-service'
import {
  isJunkSearchUrl,
  normalizeSearchUrl,
  resolveApiRoot,
  sanitizeHits,
  titleFromUrl,
  unsupportedProviderMessage,
  webSearchTools
} from './web-search-tool'

const provider = (id: ResolvedWebSearch['provider']['id']): ResolvedWebSearch['provider'] =>
  ({
    id,
    kind: id === 'bocha' ? 'search' : 'search-fetch',
    endpoint: '',
    requiresKey: true,
    keyEnv: '',
    reachability: 'stable',
    docs: ''
  }) as ResolvedWebSearch['provider']

const resolvedFor = (
  overrides: Partial<ResolvedWebSearch> & { id?: ResolvedWebSearch['provider']['id'] } = {}
): ResolvedWebSearch => {
  const { id = 'deepseek', ...rest } = overrides
  return {
    provider: provider(id),
    endpoint:
      id === 'deepseek' ? 'https://api.deepseek.com/v1/tools/search' : 'https://api.bochaai.com/v1/web-search',
    fetchEndpoint: id === 'deepseek' ? 'https://api.deepseek.com/v1/tools/fetch' : undefined,
    apiKey: 'key-123',
    resultCount: 5,
    fetchContent: true,
    ...rest
  }
}

function tools(resolved: ResolvedWebSearch | null) {
  const built = webSearchTools({ target: async () => resolved })
  return {
    search: built.find((tool) => tool.name === 'harness_web_search')!,
    context: built.find((tool) => tool.name === 'harness_url_context')!
  }
}

const run = (tool: { execute: Function }, params: unknown) =>
  tool.execute('call-1', params, new AbortController().signal, undefined, NO_CONTEXT)

/** The tools under test never touch the extension context. */
const NO_CONTEXT = {} as never

const bodyText = (result: { content: Array<{ text: string }> }) => result.content[0].text

/** Every provider answers through fetch; assert the request shape and reply. */
let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const reply = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' }
  })

describe('web search URL handling', () => {
  it('strips tracking parameters and the fragment but keeps meaningful ones', () => {
    expect(normalizeSearchUrl('https://a.test/x?utm_source=1&id=7&lang=en#f')).toBe(
      'https://a.test/x?id=7'
    )
  })

  it('keeps YouTube parameters so the same video is not collapsed', () => {
    expect(normalizeSearchUrl('https://www.youtube.com/watch?v=abc&utm_medium=x')).toBe(
      'https://www.youtube.com/watch?v=abc&utm_medium=x'
    )
  })

  it('rejects binary targets and non-http schemes', () => {
    expect(isJunkSearchUrl('https://a.test/file.zip')).toBe(true)
    expect(isJunkSearchUrl('file:///etc/passwd')).toBe(true)
    expect(isJunkSearchUrl('https://a.test/article')).toBe(false)
  })

  it('drops duplicates, junk and missing URLs while keeping order', () => {
    const hits = sanitizeHits([
      { title: 'A', url: 'https://a.test/1?utm_source=x' },
      { title: 'A again', url: 'https://a.test/1' },
      { title: 'Zip', url: 'https://a.test/x.zip' },
      { title: '', url: 'https://a.test/path/page' }
    ])
    expect(hits.map((hit) => hit.url)).toEqual([
      'https://a.test/1',
      'https://a.test/path/page'
    ])
    // A missing title falls back to the last path segment.
    expect(hits[1].title).toBe('page')
  })

  it('derives a readable title from a URL path', () => {
    expect(titleFromUrl('https://a.test/docs/guide')).toBe('guide')
    expect(titleFromUrl('https://a.test/')).toBe('a.test')
  })
})

describe('resolveApiRoot', () => {
  it('reduces the search endpoint to the API root', () => {
    expect(resolveApiRoot('https://api.deepseek.com/v1/tools/search')).toBe(
      'https://api.deepseek.com'
    )
  })

  it('keeps a proxy origin instead of leaking credentials to the vendor host', () => {
    expect(resolveApiRoot('https://relay.test/deepseek/v1/tools/fetch')).toBe(
      'https://relay.test/deepseek'
    )
  })

  it('strips anthropic and versioned suffixes from a configured base URL', () => {
    expect(resolveApiRoot('https://relay.test/deepseek/anthropic')).toBe('https://relay.test/deepseek')
    expect(resolveApiRoot('https://relay.test/deepseek/v1')).toBe('https://relay.test/deepseek')
  })
})

describe('harness_web_search tool', () => {
  it('refuses to run when no provider is enabled', async () => {
    await expect(run(tools(null).search, { query: 'x' })).rejects.toThrow(
      /No web search provider is enabled/
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reports providers whose transport is not wired yet', async () => {
    await expect(
      run(tools(resolvedFor({ id: 'tavily' })).search, { query: 'x' })
    ).rejects.toThrow(/not wired for "tavily" yet/)
    expect(unsupportedProviderMessage('exa')).toMatch(/not wired for "exa" yet/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends the panel result count and formats DeepSeek hits', async () => {
    fetchMock.mockResolvedValue(
      reply({
        results: [
          {
            title: 'Docs',
            url: 'https://a.test/docs?utm_source=x',
            summary: 'The summary',
            site_name: 'A',
            date: '2025-01-02'
          }
        ]
      })
    )

    const result = await run(tools(resolvedFor()).search, { query: 'deepseek search' })

    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.deepseek.com/v1/tools/search')
    // Full pages are never requested: the summary is what the model needs.
    expect(JSON.parse(init.body)).toEqual({
      query: 'deepseek search',
      count: 5,
      need_content: false
    })
    expect(init.headers.Authorization).toBe('Bearer key-123')

    const text = bodyText(result)
    expect(text).toContain('## 1. Docs')
    expect(text).toContain('https://a.test/docs')
    expect(text).toContain('A · 2025-01-02')
    expect(text).toContain('The summary')
    expect(result.details).toMatchObject({
      provider: 'deepseek',
      resultCount: 1,
      sources: [{ title: 'Docs', url: 'https://a.test/docs' }]
    })
  })

  it('prefers summary over snippet, matching the documented model-facing text', async () => {
    fetchMock.mockResolvedValue(
      reply({ results: [{ url: 'https://a.test/x', snippet: 'display', summary: 'model text' }] })
    )
    const text = bodyText(await run(tools(resolvedFor()).search, { query: 'q' }))
    expect(text).toContain('model text')
    expect(text).not.toContain('display')
  })

  it('treats an empty result list as a normal answer, not an error', async () => {
    fetchMock.mockResolvedValue(reply({ results: [] }))
    const result = await run(tools(resolvedFor()).search, { query: 'nothing' })
    expect(bodyText(result)).toContain('No results found.')
    expect(result.details.resultCount).toBe(0)
  })

  it('reads Bocha webPages.value', async () => {
    fetchMock.mockResolvedValue(
      reply({
        webPages: { value: [{ name: 'B', url: 'https://b.test/1', summary: 'b summary' }] }
      })
    )
    const result = await run(tools(resolvedFor({ id: 'bocha' })).search, { query: 'q' })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.bochaai.com/v1/web-search')
    expect(JSON.parse(init.body)).toMatchObject({ query: 'q', count: 5 })
    expect(bodyText(result)).toContain('## 1. B')
    expect(result.details).toMatchObject({ provider: 'bocha', resultCount: 1 })
  })

  it('accepts the data-wrapped Bocha envelope', async () => {
    fetchMock.mockResolvedValue(
      reply({ data: { webPages: { value: [{ name: 'C', url: 'https://c.test/1' }] } } })
    )
    const result = await run(tools(resolvedFor({ id: 'bocha' })).search, { query: 'q' })
    expect(result.details.resultCount).toBe(1)
  })

  it('maps provider failures to actionable messages', async () => {
    fetchMock.mockResolvedValue(reply({ error: { message: 'bad' } }, 401))
    await expect(run(tools(resolvedFor()).search, { query: 'q' })).rejects.toThrow(
      /credentials were rejected/
    )

    fetchMock.mockResolvedValue(reply({}, 429))
    await expect(run(tools(resolvedFor()).search, { query: 'q' })).rejects.toThrow(
      /rate limit exceeded/
    )
  })

  it('fetches requested URLs through the provider fetch endpoint', async () => {
    fetchMock
      .mockResolvedValueOnce(reply({ results: [{ title: 'Hit', url: 'https://a.test/1' }] }))
      .mockResolvedValueOnce(reply({ title: 'Page', content: '# Body' }))

    const result = await run(tools(resolvedFor()).search, {
      query: 'q',
      urls: ['https://a.test/page']
    })

    const [fetchUrl, fetchInit] = fetchMock.mock.calls[1]
    expect(fetchUrl).toBe('https://api.deepseek.com/v1/tools/fetch')
    expect(JSON.parse(fetchInit.body)).toEqual({ url: 'https://a.test/page' })
    expect(bodyText(result)).toContain('## Fetched: Page')
    expect(bodyText(result)).toContain('# Body')
  })

  it('honours the "Return page text" switch instead of silently fetching', async () => {
    fetchMock.mockResolvedValueOnce(reply({ results: [] }))
    const result = await run(tools(resolvedFor({ fetchContent: false })).search, {
      query: 'q',
      urls: ['https://a.test/page']
    })
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(bodyText(result)).toContain('Skipped 1 URL(s)')
  })

  it('skips URL retrieval for a search-only provider', async () => {
    fetchMock.mockResolvedValueOnce(reply({ webPages: { value: [] } }))
    const result = await run(tools(resolvedFor({ id: 'bocha' })).search, {
      query: 'q',
      urls: ['https://a.test/page']
    })
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(bodyText(result)).toContain('has no page retrieval endpoint')
  })

  it('keeps the search answer when one URL fails to fetch', async () => {
    fetchMock
      .mockResolvedValueOnce(reply({ results: [{ title: 'Hit', url: 'https://a.test/1' }] }))
      .mockResolvedValueOnce(reply({ error: { message: 'gone' } }, 404))

    const result = await run(tools(resolvedFor()).search, {
      query: 'q',
      urls: ['https://a.test/dead']
    })
    const text = bodyText(result)
    expect(text).toContain('## 1. Hit')
    expect(text).toContain('## Fetch failed: https://a.test/dead')
  })

  it('stops before any request when the call is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const tool = tools(resolvedFor()).search
    await expect(
      tool.execute('id', { query: 'q' }, controller.signal, undefined, NO_CONTEXT)
    ).rejects.toThrow()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('harness_url_context tool', () => {
  it('retrieves each URL and reports per-URL status', async () => {
    fetchMock
      .mockResolvedValueOnce(reply({ title: 'One', content: 'body one' }))
      .mockResolvedValueOnce(reply({ error: { message: 'nope' } }, 404))

    const result = await run(tools(resolvedFor()).context, {
      urls: ['https://a.test/1', 'https://a.test/2']
    })

    const text = bodyText(result)
    expect(text).toContain('Retrieved 1/2 URL(s)')
    expect(text).toContain('## One')
    expect(text).toContain('## Failed: https://a.test/2')
    expect(result.details).toMatchObject({
      retrieved: ['https://a.test/1'],
      failed: [{ url: 'https://a.test/2' }]
    })
  })

  it('stays unavailable for a search-only provider', async () => {
    await expect(
      run(tools(resolvedFor({ id: 'bocha' })).context, { urls: ['https://a.test/1'] })
    ).rejects.toThrow(/has no page retrieval endpoint/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses when the panel disabled page text', async () => {
    await expect(
      run(tools(resolvedFor({ fetchContent: false })).context, { urls: ['https://a.test/1'] })
    ).rejects.toThrow(/Return page text/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses when no provider is enabled', async () => {
    await expect(run(tools(null).context, { urls: ['https://a.test/1'] })).rejects.toThrow(
      /No web search provider is enabled/
    )
  })
})
