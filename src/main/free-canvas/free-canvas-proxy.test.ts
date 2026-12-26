import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocketServer, WebSocket } from 'ws'
import { buildFreeCanvasCatalog, FreeCanvasProxy } from './free-canvas-proxy'
import type { ModelDefinition, ProviderProfile } from '@shared/types/domain'

const servers: Server[] = []
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve())
          server.closeAllConnections?.()
        })
    )
  )
})

function provider(overrides: Partial<ProviderProfile>): ProviderProfile {
  return {
    id: 'p',
    key: 'openai',
    name: 'openai',
    displayName: 'OpenAI',
    enabled: true,
    protocol: 'openai-completions',
    baseUrl: 'https://api.openai.com/v1',
    apiKeyRef: null,
    apiKey: { kind: 'literal', literal: 'sk-test' },
    headers: {},
    authHeader: true,
    timeout: null,
    defaultModelId: null,
    modelCount: 0,
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

function model(overrides: Partial<ModelDefinition>): ModelDefinition {
  return {
    id: 'openai::gpt-image-1',
    providerId: 'openai',
    modelId: 'gpt-image-1',
    displayName: 'gpt-image-1',
    protocol: 'openai-completions',
    enabled: true,
    capabilities: {},
    contextWindow: null,
    maxOutputTokens: null,
    reasoning: false,
    vision: false,
    tools: false,
    streaming: false,
    thinkingLevels: null,
    metadata: {},
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

async function listen(
  handler: (
    path: string,
    method: string,
    headers?: { host?: string; origin?: string },
    body?: string
  ) => { status: number; body: unknown }
): Promise<string> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
    request.once('end', () => {
      const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
      const result = handler(
        path,
        request.method ?? 'GET',
        request.headers,
        Buffer.concat(chunks).toString('utf8')
      )
      response.writeHead(result.status, { 'content-type': 'application/json' })
      response.end(result.status === 204 ? undefined : JSON.stringify(result.body))
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

describe('free canvas provider catalog', () => {
  it('exposes enabled Pi-Harness providers as workbench channels with capability hints', () => {
    const catalog = buildFreeCanvasCatalog(
      [
        provider({ key: 'openai' }),
        provider({ key: 'local', displayName: 'Local', localNoAuth: true, apiKey: null }),
        provider({ key: 'off', enabled: false }),
        provider({ key: 'blank', baseUrl: '' })
      ],
      [
        model({ id: 'openai::gpt-image-1', modelId: 'gpt-image-1' }),
        model({ id: 'openai::sora-2', modelId: 'sora-2' }),
        model({ id: 'openai::gpt-5', modelId: 'gpt-5' }),
        model({ id: 'local::qwen-image', providerId: 'local', modelId: 'qwen-image' }),
        model({ id: 'off::gpt-image-1', providerId: 'off', modelId: 'gpt-image-1' })
      ]
    )
    expect(catalog.channels.map((channel) => channel.id)).toEqual(['openai', 'local'])
    const openai = catalog.channels[0]!
    expect(openai.baseUrl).toBe('https://api.openai.com/v1')
    expect(openai.groups).toHaveLength(1)
    expect(openai.groups[0]!.hasApiKey).toBe(true)
    expect(openai.groups[0]!.models).toEqual([
      { name: 'gpt-image-1', capability: 'image' },
      { name: 'sora-2', capability: 'video' },
      { name: 'gpt-5', capability: 'text' }
    ])
    expect(catalog.channels[1]!.groups[0]!.hasApiKey).toBe(true)
  })
})

function videoTask(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    operationId: 'op-1',
    fingerprint: 'f',
    sessionId: null,
    providerKey: 'openai',
    modelId: 'sora-2',
    mode: 't2v',
    prompt: 'p',
    protocol: 'openai-videos',
    status: 'pending',
    lastKnownStatus: 'unknown',
    progress: null,
    taskId: null,
    failedStage: null,
    message: null,
    error: null,
    nextAction: 'query_video_task',
    submit: null,
    mediaUrl: null,
    savedTo: null,
    bytes: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

function fakeDeps(overrides: Record<string, unknown> = {}) {
  const invokeImageModel = vi.fn(async () => ({
    mimeType: 'image/png',
    base64: 'aW1hZ2U=',
    revisedPrompt: null
  }))
  const generate = vi.fn(async () => ({
    task: videoTask(),
    resolved: { protocol: 'openai-videos', values: {}, sources: {}, omitted: [] }
  }))
  const query = vi.fn(async () => ({
    task: videoTask({ status: 'completed', mediaUrl: 'pi-media://video/op-1' }),
    resolved: { protocol: 'openai-videos', values: {}, sources: {}, omitted: [] }
  }))
  const deps = {
    providers: {
      list: async () => [provider({})],
      get: async (key: string) => (key === 'openai' ? provider({}) : null),
      invokeImageModel
    },
    models: {
      list: async () => [
        model({}),
        model({
          id: 'openai::sora-2',
          modelId: 'sora-2',
          capabilities: { video: { t2v: true, i2v: true } }
        })
      ]
    },
    video: { generate, query },
    ...overrides
  }
  return { deps: deps as never, invokeImageModel, generate, query }
}

describe('FreeCanvasProxy', () => {
  it('serves the live Pi-Harness catalog without real credentials and ignores provider channel writes', async () => {
    const upstreamBodies: string[] = []
    const upstream = await listen((path, method) => {
      upstreamBodies.push(`${method} ${path}`)
      if (path === '/api/channels' && method === 'GET') return { status: 200, body: null }
      return { status: 200, body: { forwarded: path } }
    })
    const { deps } = fakeDeps()
    const proxy = new FreeCanvasProxy(deps, () => upstream)
    const url = await proxy.start(0)

    const channels = await fetch(`${url}/api/channels`).then((response) => response.json())
    expect(channels.channels).toEqual([
      {
        id: 'openai',
        name: 'OpenAI',
        baseUrl: 'https://api.openai.com/v1',
        groups: [
          {
            id: 'openai',
            name: 'OpenAI',
            apiKey: 'managed-by-pi-harness',
            hasApiKey: true,
            models: [
              { name: 'gpt-image-1', capability: 'image' },
              { name: 'sora-2', capability: 'video' }
            ]
          }
        ]
      }
    ])
    expect(JSON.stringify(channels)).not.toContain('sk-test')

    const saved = await fetch(`${url}/api/channels`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        channels: [
          {
            id: 'openai',
            name: 'Renamed in canvas',
            baseUrl: 'https://api.openai.com/v1',
            groups: [
              {
                id: 'openai',
                name: 'OpenAI',
                apiKey: '',
                hasApiKey: true,
                models: [{ name: 'gpt-image-1', capability: 'image' }]
              }
            ]
          }
        ],
        clientId: 'c'
      })
    }).then((response) => response.json())
    expect(saved.channels).toHaveLength(1)
    expect(saved.channels[0].name).toBe('OpenAI')

    const models = await fetch(`${url}/api/channels/models`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ groupId: 'openai', format: 'openai' })
    }).then((response) => response.json())
    expect(models).toEqual(['gpt-image-1', 'sora-2'])

    const workspace = await fetch(`${url}/api/workspace-config`).then((response) => response.json())
    expect(workspace).toEqual({ key: 'workspace', value: null })

    const projects = await fetch(`${url}/api/storage/projects`).then((response) => response.json())
    expect(projects).toEqual({ forwarded: '/api/storage/projects' })
    expect(upstreamBodies).toEqual([
      'GET /api/channels',
      'PUT /api/channels',
      'GET /api/storage/projects'
    ])
    await proxy.stop()
  })

  it('keeps a newly added canvas channel editable instead of dropping it', async () => {
    let stored: unknown[] = []
    const upstream = await listen((path, method, _headers, body) => {
      if (path === '/api/channels' && method === 'GET') {
        return { status: 200, body: stored.length ? { channels: stored } : null }
      }
      if (path === '/api/channels' && method === 'PUT') {
        const input = JSON.parse(body ?? '{}') as { channels?: unknown[] }
        stored = input.channels ?? []
        return { status: 200, body: { channels: stored } }
      }
      return { status: 200, body: {} }
    })
    const { deps } = fakeDeps()
    const proxy = new FreeCanvasProxy(deps, () => upstream)
    const url = await proxy.start(0)

    const draft = { id: 'local-1', name: '渠道 2', baseUrl: '', groups: [] }
    const saved = await fetch(`${url}/api/channels`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channels: [draft], clientId: 'c' })
    }).then((response) => response.json())
    expect(saved.channels.map((channel: { id: string }) => channel.id)).toEqual([
      'openai',
      'local-1'
    ])
    expect(stored).toEqual([draft])

    const reloaded = await fetch(`${url}/api/channels`).then((response) => response.json())
    expect(reloaded.channels.map((channel: { id: string }) => channel.id)).toEqual([
      'openai',
      'local-1'
    ])
    await proxy.stop()
  })

  it('presents the workbench its own origin on forwarded storage writes', async () => {
    const seen: Array<{ path: string; method: string; host?: string; origin?: string }> = []
    const upstream = await listen((path, method, headers) => {
      seen.push({ path, method, host: headers?.host, origin: headers?.origin })
      return { status: 204, body: {} }
    })
    const { deps } = fakeDeps()
    const proxy = new FreeCanvasProxy(deps, () => upstream)
    const url = await proxy.start(0)
    const response = await fetch(`${url}/api/storage/scripts/state`, {
      method: 'PUT',
      headers: {
        origin: url,
        'content-type': 'application/json',
        'x-canvas-client-id': 'client-1'
      },
      body: JSON.stringify({ value: { scripts: [] }, clientId: 'client-1' })
    })
    expect(response.status).toBe(204)
    expect(seen).toEqual([
      {
        path: '/api/storage/scripts/state',
        method: 'PUT',
        host: new URL(upstream).host,
        origin: upstream
      }
    ])
    await proxy.stop()
  })

  it('tunnels storage event WebSocket upgrades to the workbench', async () => {
    const received: string[] = []
    const upstream = createServer()
    servers.push(upstream)
    const wss = new WebSocketServer({ noServer: true })
    upstream.on('upgrade', (request, socket, head) => {
      wss.handleUpgrade(request, socket, head, (client) => {
        client.on('message', (data) => {
          received.push(String(data))
          client.send(`echo:${String(data)}`)
        })
      })
    })
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    const upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
    const { deps } = fakeDeps()
    const proxy = new FreeCanvasProxy(deps, () => upstreamUrl)
    const url = await proxy.start(0)

    const client = new WebSocket(`${url.replace('http', 'ws')}/api/storage/events`, {
      headers: { origin: url }
    })
    try {
      const echoed = await new Promise<string>((resolve, reject) => {
        client.on('open', () => client.send('ping'))
        client.on('message', (data) => {
          if (String(data).startsWith('echo:')) resolve(String(data))
        })
        client.on('error', reject)
        setTimeout(() => reject(new Error('timed out waiting for tunneled WebSocket')), 5000).unref()
      })
      expect(echoed).toBe('echo:ping')
      expect(received).toEqual(['ping'])
    } finally {
      client.terminate()
      await proxy.stop()
      wss.clients.forEach((ws) => ws.terminate())
      wss.close()
    }
  })

  it('runs image and video calls through the Pi-Harness services and exits the canvas model contract', async () => {
    const upstream = await listen(() => ({ status: 404, body: {} }))
    const { deps, invokeImageModel, generate, query } = fakeDeps()
    const proxy = new FreeCanvasProxy(deps, () => upstream)
    const url = await proxy.start(0)
    const post = (path: string, body: unknown) =>
      fetch(`${url}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      }).then(async (response) => ({ status: response.status, body: await response.json() }))

    const image = await post('/api/models/execute', {
      action: 'image',
      call: {
        groupId: 'openai',
        model: 'gpt-image-1',
        scriptId: 'x',
        script: 'y',
        systemPrompt: '',
        reasoningEffort: 'auto'
      },
      prompt: 'a red boat',
      options: { size: '1024x1536', quality: 'high' }
    })
    expect(image).toEqual({ status: 200, body: { mimeType: 'image/png', base64: 'aW1hZ2U=' } })
    expect(invokeImageModel).toHaveBeenCalledWith({
      providerKey: 'openai',
      modelId: 'gpt-image-1',
      prompt: 'a red boat',
      size: '1024x1536',
      quality: 'high'
    })

    const edited = await post('/api/models/execute', {
      action: 'image',
      call: { groupId: 'openai', model: 'gpt-image-1' },
      prompt: 'make it blue',
      images: [{ url: 'data:image/jpeg;base64,cmVm' }]
    })
    expect(edited.status).toBe(200)
    expect(invokeImageModel).toHaveBeenLastCalledWith({
      providerKey: 'openai',
      modelId: 'gpt-image-1',
      prompt: 'make it blue',
      sourceImage: { mimeType: 'image/jpeg', base64: 'cmVm', fileName: 'reference.png' }
    })

    const submit = await post('/api/models/task', {
      taskId: 'canvas-task-1',
      request: {
        action: 'video',
        call: {
          groupId: 'openai',
          model: 'sora-2',
          scriptId: 'x',
          script: 'y',
          systemPrompt: '',
          reasoningEffort: 'auto'
        },
        prompt: 'a slow pan',
        options: { seconds: 8, size: '1280x720' }
      }
    })
    expect(submit.status).toBe(200)
    expect(submit.body).toMatchObject({ taskId: 'op-1', status: 'pending' })
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({
        providerKey: 'openai',
        modelId: 'sora-2',
        mode: 't2v',
        prompt: 'a slow pan',
        duration: 8,
        size: '1280x720'
      })
    )

    const polled = await fetch(`${url}/api/models/task/op-1`).then((response) => response.json())
    expect(polled).toMatchObject({
      taskId: 'op-1',
      status: 'completed',
      result: { url: 'pi-media://video/op-1', mimeType: 'video/mp4' }
    })
    expect(query).toHaveBeenCalledWith('op-1')

    const rejected = await post('/api/models/execute', {
      action: 'image',
      call: { groupId: 'openai', model: 'sora-2' },
      prompt: 'wrong capability'
    })
    expect(rejected.status).toBe(502)
    expect(rejected.body.error.code).toBe('VALIDATION_ERROR')
    expect(invokeImageModel).toHaveBeenCalledTimes(2)

    const missing = await post('/api/models/execute', {
      action: 'image',
      call: { groupId: 'ghost', model: 'gpt-image-1' },
      prompt: 'no provider'
    })
    expect(missing.status).toBe(502)
    const unsupported = await post('/api/models/execute', { action: 'text', call: {} })
    expect(unsupported.status).toBe(400)
    expect(invokeImageModel).toHaveBeenCalledTimes(2)
    await proxy.stop()
  })
})
