import { describe, expect, it, vi } from 'vitest'
import { findMediaScript } from '@shared/media-scripts'
import {
  compileMediaScript,
  runMediaScript,
  validateMediaScript,
  type ScriptRequestTrace
} from './media-script-runtime'
import { resolveVideoScript } from '../video/video-script-adapter'

function sourceOf(id: string): string {
  const script = findMediaScript(id)
  if (!script) throw new Error(`missing script ${id}`)
  return script.source
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  })
}

describe('media call script runtime', () => {
  it('refuses a source without a main function', () => {
    expect(() => compileMediaScript('const x = 1')).toThrow('SCRIPT_ENTRY_REQUIRED')
    expect(() => compileMediaScript('   ')).toThrow('SCRIPT_ENTRY_REQUIRED')
  })

  it('passes model inputs and applies provider headers plus bearer auth', async () => {
    const fetchImpl = vi.fn(async () => json({ id: 'video_1', status: 'queued' }))
    const result = await runMediaScript({
      source: sourceOf('openai-videos'),
      capability: 'video',
      model: 'sora-2',
      baseUrl: 'https://relay.test/v1/',
      prompt: 'a cat',
      options: { seconds: 8, seed: 7 },
      runtime: {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        headers: { 'X-Relay': 'yes' },
        authHeader: true,
        apiKey: 'secret-key'
      }
    })
    expect(result).toEqual({ id: 'video_1', status: 'queued' })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://relay.test/v1/videos')
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer secret-key',
      'X-Relay': 'yes',
      'Content-Type': 'application/json'
    })
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'sora-2',
      prompt: 'a cat',
      seconds: '8',
      seed: 7
    })
  })

  it('drops Content-Type for a FormData body and never reports body values', async () => {
    const traces: ScriptRequestTrace[] = []
    const fetchImpl = vi.fn(async () => json({ id: 'video_1' }))
    await runMediaScript({
      source: sourceOf('openai-videos'),
      capability: 'video',
      model: 'sora-2',
      baseUrl: 'https://relay.test/v1',
      prompt: 'a cat',
      images: ['data:image/png;base64,AAAA'],
      sourceImages: [
        { dataUrl: 'data:image/png;base64,AAAA', mimeType: 'image/png', fileName: 'frame.png' }
      ],
      config: { openaiReference: 'multipart' },
      runtime: {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        authHeader: true,
        apiKey: 'secret-key',
        onRequest: (trace) => traces.push(trace)
      }
    })
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(init.body).toBeInstanceOf(FormData)
    const headers = init.headers as Record<string, string>
    expect(Object.keys(headers).some((name) => name.toLowerCase() === 'content-type')).toBe(false)
    expect(traces[0]).toMatchObject({
      method: 'POST',
      form: 'multipart',
      status: 200
    })
    expect(traces[0]!.fields).toContain('input_reference')
    expect(JSON.stringify(traces)).not.toContain('AAAA')
    expect(JSON.stringify(traces)).not.toContain('a cat')
  })

  it('carries the HTTP status, body and retry-after of a failed request', async () => {
    const fetchImpl = vi.fn(async () =>
      json(
        { error: { message: 'The engine is currently overloaded' } },
        503,
        { 'retry-after': '0' }
      )
    )
    await expect(
      runMediaScript({
        source: sourceOf('openai-image'),
        capability: 'image',
        model: 'flux-1.1',
        baseUrl: 'https://relay.test/v1',
        prompt: 'a lighthouse',
        runtime: { fetchImpl: fetchImpl as unknown as typeof fetch }
      })
    ).rejects.toMatchObject({
      name: 'MediaScriptHttpError',
      status: 503,
      headers: { 'retry-after': '0' }
    })
  })

  it('retries once without response_format when the provider rejects it', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        json({ error: { message: 'Unrecognized request argument: response_format' } }, 400)
      )
      .mockResolvedValueOnce(json({ data: [{ b64_json: 'iVBORw==' }] }))
    const result = await runMediaScript({
      source: sourceOf('openai-image'),
      capability: 'image',
      model: 'flux-1.1',
      baseUrl: 'https://relay.test/v1',
      prompt: 'a lighthouse',
      runtime: { fetchImpl: fetchImpl as unknown as typeof fetch }
    })
    expect(result).toEqual([{ b64_json: 'iVBORw==' }])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    const bodies = fetchImpl.mock.calls.map(
      (call) => JSON.parse(String((call as unknown as [string, RequestInit])[1].body))
    )
    expect(bodies[0].response_format).toBe('b64_json')
    expect(bodies[1].response_format).toBeUndefined()
  })

  it('validates a script before any request and reports its own errors', async () => {
    const fetchImpl = vi.fn()
    const errors = await validateMediaScript({
      source: sourceOf('stability'),
      capability: 'video',
      model: 'stable-video',
      baseUrl: 'https://api.stability.ai',
      prompt: 'a cat',
      runtime: { fetchImpl: fetchImpl as unknown as typeof fetch }
    })
    expect(errors).toEqual([
      'The Stability video API only animates a source image; text-to-video is unavailable.'
    ])
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('uploads a data URL to the image host from toPublicUrl, and keeps it when hosting is off', async () => {
    const upload = vi.fn(async () => ({
      url: 'https://cdn.test/reference.png',
      key: 'reference.png',
      bytes: 3
    }))
    const source = `async function main(params) { return [await params.utils.toPublicUrl("data:image/png;base64,AAAA")]; }`
    const fetchImpl = vi.fn(async () => json({}))
    const hosted = await runMediaScript({
      source,
      capability: 'image',
      model: 'm',
      baseUrl: 'https://relay.test/v1',
      runtime: {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        imageHost: { settings: async () => ({ enabled: true }), upload } as never
      }
    })
    expect(hosted).toEqual(['https://cdn.test/reference.png'])
    expect(upload).toHaveBeenCalledWith({ base64: 'AAAA', mimeType: 'image/png', name: 'reference' })

    const plain = await runMediaScript({
      source,
      capability: 'image',
      model: 'm',
      baseUrl: 'https://relay.test/v1',
      runtime: {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        imageHost: { settings: async () => ({ enabled: false }), upload: vi.fn() } as never
      }
    })
    expect(plain).toEqual(['data:image/png;base64,AAAA'])
  })

  it('strips credential query parameters from the traced URL', async () => {
    const traces: ScriptRequestTrace[] = []
    const fetchImpl = vi.fn(async () => json({ request_id: 'rq-1' }))
    await runMediaScript({
      source: sourceOf('custom-json'),
      capability: 'video',
      model: 'm',
      baseUrl: 'https://relay.test/v1',
      prompt: 'p',
      config: {
        customJson: {
          createPath: '/task',
          queryPath: '/task/{taskId}',
          auth: 'query',
          authName: 'api_key',
          fields: { model: 'model', prompt: 'prompt' },
          response: { taskId: 'request_id' }
        }
      },
      runtime: {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        apiKey: 'secret-key',
        authHeader: true,
        onRequest: (trace) => traces.push(trace)
      }
    })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://relay.test/v1/task?api_key=secret-key')
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined()
    expect(traces[0]?.url).toBe('https://relay.test/v1/task')
  })
})

describe('media script resolution', () => {
  it('maps a legacy protocol to its builtin script and lets scriptId/custom source win', () => {
    expect(resolveVideoScript({ protocol: 'vidu' }, 'https://relay.test/v1')).toMatchObject({
      scriptId: 'vidu'
    })
    expect(
      resolveVideoScript({ protocol: 'vidu', scriptId: 'custom-video', script: 'async function main() {}' }, 'https://relay.test/v1')
    ).toEqual({ scriptId: 'custom-video', source: 'async function main() {}' })
    expect(
      resolveVideoScript({ scriptId: 'my-script', script: 'async function main() {}' }, null)
    ).toEqual({ scriptId: 'my-script', source: 'async function main() {}' })
  })

  it('refuses an unknown legacy protocol or script without a source', () => {
    expect(() =>
      resolveVideoScript({ protocol: 'pika-legacy' as never }, 'https://relay.test/v1')
    ).toThrow(/no longer provides/)
    expect(() => resolveVideoScript({ scriptId: 'missing-script' }, 'https://relay.test/v1')).toThrow(
      /missing-script/
    )
  })

  it('infers the script from the endpoint when the model declares none', () => {
    expect(resolveVideoScript(undefined, 'https://dashscope.aliyuncs.com/api/v1')).toMatchObject({
      scriptId: 'dashscope'
    })
    expect(resolveVideoScript(undefined, 'https://relay.test/v1')).toMatchObject({
      scriptId: 'openai-videos'
    })
  })
})

describe('image scripts', () => {
  it('sends the Responses image tool shape for a mainline model', async () => {
    const fetchImpl = vi.fn(async () =>
      json({ output: [{ type: 'image_generation_call', result: 'iVBORw==', revised_prompt: 'a cat' }] })
    )
    const result = await runMediaScript({
      source: sourceOf('openai-responses-image'),
      capability: 'image',
      model: 'gpt-6.2-sol',
      baseUrl: 'https://api.openai.com/v1',
      prompt: 'a cat',
      runtime: { fetchImpl: fetchImpl as unknown as typeof fetch, authHeader: true, apiKey: 'k' }
    })
    expect(result).toEqual([{ b64_json: 'iVBORw==', revised_prompt: 'a cat' }])
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.openai.com/v1/responses')
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'gpt-6.2-sol',
      tools: [{ type: 'image_generation' }],
      tool_choice: { type: 'image_generation' },
      input: 'a cat'
    })
  })

  it('rejects an unusable pixel size before calling the provider', async () => {
    const fetchImpl = vi.fn()
    await expect(
      runMediaScript({
        source: sourceOf('openai-image'),
        capability: 'image',
        model: 'flux-1.1',
        baseUrl: 'https://relay.test/v1',
        prompt: 'p',
        options: { size: '999x999' },
        runtime: { fetchImpl: fetchImpl as unknown as typeof fetch }
      })
    ).rejects.toThrow('unsupported image size')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('sends the Gemini generateContent shape with inline reference data', async () => {
    const fetchImpl = vi.fn(async () =>
      json({
        candidates: [
          { content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'iVBORw==' } }] } }
        ]
      })
    )
    const result = await runMediaScript({
      source: sourceOf('gemini-image'),
      capability: 'image',
      model: 'gemini-2.5-flash-image',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      prompt: 'a cat',
      images: ['data:image/png;base64,AAAA'],
      options: { ratio: '16:9' },
      runtime: {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        authHeader: true,
        apiKey: 'gemini-key'
      }
    })
    expect(result).toEqual(['data:image/png;base64,iVBORw=='])
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent'
    )
    const body = JSON.parse(String(init.body))
    expect(body.generationConfig.imageConfig).toEqual({ aspectRatio: '16:9' })
    expect(body.contents[0].parts[1].inlineData).toEqual({
      mimeType: 'image/png',
      data: 'AAAA'
    })
  })
})
