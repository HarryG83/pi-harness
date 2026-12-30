/**
 * Loopback gateway between the embedded free canvas workbench and Pi-Harness.
 *
 * The workbench keeps its own channel/model records in its workspace, but the
 * user has one set of providers: the ones in Pi-Harness that the Images and
 * Video pages use. This gateway answers the endpoints the workbench reads for
 * those records (`/api/channels`, `/api/channels/models`, `/api/workspace-config`)
 * from the Pi-Harness provider and model stores, and answers the workbench's
 * model calls by running them through the same `ProviderService.invokeImageModel`
 * and `VideoService.generate/query` the media pages use. Every other request
 * (storage, plugins, static assets) is forwarded unchanged to the bundled
 * workbench server. Nothing is written back into the user's Pi config, and no
 * provider credential ever leaves the Main process — the workbench only sees a
 * placeholder key that is never used upstream.
 */

import {
  createServer,
  request as forwardRequest,
  type ClientRequest,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse
} from 'node:http'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Duplex } from 'node:stream'
import type { ProviderService } from '../services/provider-service'
import type { ModelService } from '../services/model-service'
import type { VideoService } from '../services/video/video-service'
import {
  isImageGenerationModel,
  IMAGE_MODEL_SIZES,
  type ImageModelSize
} from '@shared/models/image-model'
import { isVideoStudioModel } from '@shared/models/video-model'
import type { ModelDefinition, ProviderProfile } from '@shared/types/domain'
import type { FreeCanvasChannel, FreeCanvasGroup } from '@shared/free-canvas/schema'
import { AppError, NotFoundError, ValidationError } from '../services/errors'
import { log, redactSecretText } from '../services/logger'
import {
  CANVAS_BUNDLE_PATH,
  DIRECTOR_CLIENT_PATH,
  directorNodeClientSource,
  patchCanvasBundle
} from './canvas-bundle-patch'

const MAX_BODY_BYTES = 8 * 1024 * 1024
/** The workbench accepts storage writes up to 30 MB; never cap them lower than that. */
const MAX_REQUEST_BODY_BYTES = 32 * 1024 * 1024
/**
 * Responses whose body is forwarded without being buffered. Once a response
 * starts streaming, a working connection can stay open for a long time (asset
 * downloads, keep-alive); timers are armed only until the response starts.
 */
const FORWARD_HEADERS_TIMEOUT_MS = 15_000
const FORWARD_IDLE_TIMEOUT_MS = 30_000
/**
 * Opens a loopback connection to the bundled workbench for one proxied
 * request. Node's default agent tears down sockets that stay quiet for a few
 * seconds, which after a period of inactivity turns the workbench's next
 * storage read or save into a failed request. A fresh socket per request keeps
 * the proxy transparent.
 */
function openUpstreamRequest(
  options: {
    hostname: string
    port: string
    path: string
    method?: string
    headers: Record<string, string | string[] | undefined>
  },
  onResponse?: (response: IncomingMessage) => void
): ClientRequest {
  return forwardRequest(
    {
      protocol: 'http:',
      hostname: options.hostname,
      port: options.port,
      path: options.path,
      method: options.method,
      headers: options.headers,
      agent: false
    },
    onResponse
  )
}

/** Shown to the workbench so its own "key saved" checks pass; never used upstream. */
const PLACEHOLDER_KEY = 'managed-by-pi-harness'
const DIRECTOR_PATH_PREFIX = '/director/'
const DIRECTOR_CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml'
}

export interface FreeCanvasProxyDeps {
  providers: Pick<ProviderService, 'list' | 'get' | 'invokeImageModel'>
  models: Pick<ModelService, 'list'>
  video: Pick<VideoService, 'generate' | 'query'>
}

function isUsableProvider(provider: ProviderProfile): boolean {
  return provider.enabled && /^https?:\/\//i.test(provider.baseUrl ?? '')
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function readChannelList(payload: unknown): unknown[] {
  const record = asRecord(payload)
  return record && Array.isArray(record.channels) ? record.channels : []
}

function channelGroupIds(channels: unknown[]): Set<string> {
  const ids = new Set<string>()
  for (const channel of channels) {
    const record = asRecord(channel)
    const groups = record && Array.isArray(record.groups) ? record.groups : []
    for (const group of groups) {
      const entry = asRecord(group)
      if (entry && typeof entry.id === 'string') ids.add(entry.id)
    }
  }
  return ids
}

function providerLabel(provider: ProviderProfile): string {
  return provider.displayName || provider.name || provider.key
}

function capabilityOf(model: ModelDefinition): 'image' | 'video' | 'text' | 'audio' {
  if (isVideoStudioModel(model)) return 'video'
  if (isImageGenerationModel(model)) return 'image'
  if (model.capabilities?.audio) return 'audio'
  return 'text'
}

/** One group per Pi-Harness provider; model capability tells image from video. */
export function buildFreeCanvasCatalog(
  providers: ProviderProfile[],
  models: ModelDefinition[]
): { channels: FreeCanvasChannel[] } {
  const channels: FreeCanvasChannel[] = providers.filter(isUsableProvider).map((provider) => {
    const group: FreeCanvasGroup = {
      id: provider.key,
      name: providerLabel(provider),
      apiKey: PLACEHOLDER_KEY,
      hasApiKey: true,
      models: models
        .filter((model) => model.providerId === provider.key)
        .map((model) => ({ name: model.modelId, capability: capabilityOf(model) }))
    }
    return {
      id: provider.key,
      name: providerLabel(provider),
      baseUrl: provider.baseUrl,
      groups: [group]
    }
  })
  return { channels }
}

function readBody(request: IncomingMessage, limit = MAX_BODY_BYTES): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.byteLength
      if (size > limit) {
        request.destroy()
        reject(new Error('Request body is too large'))
        return
      }
      chunks.push(Buffer.from(chunk))
    })
    request.once('error', reject)
    request.once('end', () => resolve(Buffer.concat(chunks)))
  })
}

function parseJson(body: Buffer): unknown {
  if (!body.byteLength) return undefined
  try {
    return JSON.parse(body.toString('utf8'))
  } catch {
    return undefined
  }
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  if (response.headersSent || response.writableEnded) return
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  })
  response.end(JSON.stringify(payload))
}

function sendEmpty(response: ServerResponse, status: number): void {
  if (response.headersSent || response.writableEnded) return
  response.writeHead(status, { 'Cache-Control': 'no-store' })
  response.end()
}

/**
 * Headers for a request sent upstream from the proxy. The workbench only accepts
 * state-changing storage calls whose Origin matches the Host it sees. The view
 * talks to this proxy, so present the proxy's own host upstream; otherwise every
 * save is refused with 403. Malformed origins are left untouched.
 */
function forwardHeaders(
  request: IncomingMessage,
  target: URL,
  host: string
): Record<string, string | string[] | undefined> {
  const headers: Record<string, string | string[] | undefined> = { ...request.headers, host }
  if (request.headers.origin) {
    try {
      const origin = new URL(request.headers.origin)
      if (origin.protocol === 'http:' && origin.host === request.headers.host) {
        headers.origin = `http://${host}`
      }
    } catch {
      // Leave malformed origins untouched; the workbench rejects them.
    }
  }
  return headers
}

function toImageSize(value: unknown): ImageModelSize | undefined {
  return typeof value === 'string' && (IMAGE_MODEL_SIZES as readonly string[]).includes(value)
    ? (value as ImageModelSize)
    : undefined
}

function toImageQuality(value: unknown): 'auto' | 'low' | 'medium' | 'high' | undefined {
  return value === 'auto' || value === 'low' || value === 'medium' || value === 'high'
    ? value
    : undefined
}

/** Data URL or plain URL references the workbench sends for image/video inputs. */
function referenceData(sources: unknown): { mimeType: string; base64: string } | null {
  if (!Array.isArray(sources) || !sources.length) return null
  const first = sources[0]
  const record = (first ?? {}) as { url?: unknown; mimeType?: unknown; base64?: unknown }
  const url =
    typeof record.url === 'string' && record.url
      ? record.url
      : typeof record.mimeType === 'string' && typeof record.base64 === 'string'
        ? `data:${record.mimeType};base64,${record.base64}`
        : null
  if (!url) return null
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(url)
  if (!match) return null
  const mime = match[1]
  const mimeType = mime === 'image/jpeg' || mime === 'image/webp' ? mime : 'image/png'
  return { mimeType, base64: match[2]! }
}

function errorInfo(error: unknown): { code: string; message?: string } {
  if (error instanceof AppError)
    return { code: error.code, message: error.userMessage || error.message }
  if (error instanceof Error) return { code: 'MODEL_FAILED', message: error.message }
  return { code: 'MODEL_FAILED' }
}

function canvasTask(
  taskId: string,
  status: 'pending' | 'completed' | 'failed',
  extra: { result?: { url: string; mimeType: string }; message?: string } = {}
): Record<string, unknown> {
  return {
    taskId,
    action: 'video',
    status,
    ...(extra.result ? { result: extra.result } : {}),
    ...(extra.message ? { message: extra.message } : {}),
    updatedAt: Date.now(),
    revision: `cv-${taskId}-${Date.now()}`
  }
}

export class FreeCanvasProxy {
  private server: Server | null = null
  private url: string | null = null
  private starting: Promise<string> | null = null
  private readonly tunnels = new Set<Duplex>()
  private patchAnchorWarned = false
  /** Workbench task ids are Pi-Harness video operation ids, so no extra map is needed. */
  private readonly pendingJobs = new Map<string, Promise<void>>()
  /** Canvas-local channel video tasks handled by the bundled workbench server. */
  private readonly localCanvasTasks = new Set<string>()

  constructor(
    private readonly deps: FreeCanvasProxyDeps,
    private readonly upstreamUrl: () => string,
    private readonly directorAssetsDirectory?: string
  ) {}

  async start(port: number): Promise<string> {
    if (this.url) return this.url
    if (!this.starting) {
      this.starting = this.listen(port).finally(() => {
        this.starting = null
      })
    }
    return this.starting
  }

  private async listen(port: number): Promise<string> {
    const server = createServer((request, response) => {
      void this.handle(request, response).catch((error: unknown) => {
        log.app.warn('free canvas proxy failed', {
          detail: redactSecretText(error instanceof Error ? error.message : String(error))
        })
        sendJson(response, 502, { error: { code: 'MODEL_UNAVAILABLE' } })
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    this.server = server
    // The workbench keeps a WebSocket to `/api/storage/events` open for live updates.
    // A plain HTTP proxy would drop that upgrade and the workbench would treat the
    // closed socket as "storage unavailable", so tunnel upgrade requests upstream.
    server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      this.tunnelUpgrade(request, socket, head)
    })
    const address = server.address()
    const actual = typeof address === 'object' && address ? address.port : port
    this.url = `http://127.0.0.1:${actual}`
    return this.url
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    this.url = null
    for (const tunnel of this.tunnels) tunnel.destroy()
    this.tunnels.clear()
    await Promise.allSettled([...this.pendingJobs.values()])
    this.pendingJobs.clear()
    if (!server) return
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections?.()
    })
  }

  private tunnelUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const target = new URL(request.url ?? '/', this.upstreamUrl())
    const headers = forwardHeaders(request, target, target.host)
    headers.connection = 'Upgrade'
    headers.upgrade = request.headers.upgrade ?? 'websocket'
    const upstream = openUpstreamRequest({
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method: request.method,
      headers
    })
    this.tunnels.add(socket)
    let closed = false
    const cleanup = (): void => {
      if (closed) return
      closed = true
      this.tunnels.delete(socket)
      upstream.destroy()
      socket.destroy()
    }
    upstream.on('upgrade', (response, upstreamSocket, upstreamHead) => {
      upstreamSocket.on('error', cleanup)
      socket.on('error', cleanup)
      const lines = [`HTTP/1.1 ${response.statusCode ?? 101} ${response.statusMessage ?? ''}`]
      for (const [name, value] of Object.entries(response.headers)) {
        const values = Array.isArray(value) ? value : value === undefined ? [] : [value]
        for (const item of values) lines.push(`${name}: ${item}`)
      }
      socket.write(`${lines.join('\r\n')}\r\n\r\n`)
      if (upstreamHead.byteLength) socket.write(upstreamHead)
      if (head.byteLength) upstreamSocket.write(head)
      upstreamSocket.pipe(socket)
      socket.pipe(upstreamSocket)
      socket.on('close', cleanup)
      upstreamSocket.on('close', cleanup)
    })
    upstream.on('response', (response) => {
      // Upstream refused the upgrade: relay its status and close the client socket.
      const status = response.statusCode ?? 502
      socket.write(`HTTP/1.1 ${status} ${response.statusMessage ?? ''}\r\n\r\n`)
      response.resume()
      cleanup()
    })
    upstream.on('error', (error) => {
      log.app.warn('free canvas proxy upgrade failed', {
        detail: redactSecretText(error.message)
      })
      cleanup()
    })
    upstream.end()
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const method = request.method ?? 'GET'
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname

    if (path === '/api/channels') {
      if (method === 'GET') return sendJson(response, 200, await this.mergedCatalog())
      if (method === 'PUT') return this.saveChannels(request, response)
      return sendEmpty(response, 405)
    }
    if (path === '/api/channels/models' && method === 'POST') {
      const raw = await readBody(request).catch(() => Buffer.alloc(0))
      const body = parseJson(raw) as { groupId?: unknown } | undefined
      const catalog = await this.catalog()
      const channel = catalog.channels.find((item) => item.id === body?.groupId)
      if (channel) {
        return sendJson(
          response,
          200,
          channel.groups.flatMap((group) => group.models.map((model) => model.name))
        )
      }
      const local = await this.upstreamChannels()
      if (!channelGroupIds(local).has(String(body?.groupId ?? ''))) {
        return sendJson(response, 400, { error: { code: 'MODEL_CONFIG_MISSING' } })
      }
      return this.forwardBody(request, response, raw)
    }
    if (path === '/api/workspace-config') {
      if (method === 'GET') return sendJson(response, 200, { key: 'workspace', value: null })
      await readBody(request).catch(() => undefined)
      return sendEmpty(response, 204)
    }
    if (path === '/api/models/execute' && method === 'POST') {
      const raw = await readBody(request).catch(() => Buffer.alloc(0))
      const parsed = parseJson(raw)
      if (await this.isLocalChannelRequest(parsed, false)) {
        return this.forwardBody(request, response, raw)
      }
      return this.executeModel(parsed, response)
    }
    if (path === '/api/models/task' && method === 'POST') {
      const raw = await readBody(request).catch(() => Buffer.alloc(0))
      const parsed = parseJson(raw)
      if (await this.isLocalChannelRequest(parsed, true)) {
        const taskId = asRecord(parsed)?.taskId
        if (typeof taskId === 'string' && taskId) this.localCanvasTasks.add(taskId)
        return this.forwardBody(request, response, raw)
      }
      return this.submitTask(parsed, response)
    }
    if (path === DIRECTOR_CLIENT_PATH && method === 'GET') {
      const script = directorNodeClientSource()
      response.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Content-Length': String(Buffer.byteLength(script)),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      })
      response.end(script)
      return
    }
    if (path === CANVAS_BUNDLE_PATH && method === 'GET') {
      return this.forwardPatchedCanvasBundle(request, response)
    }
    if (path === '/director' || path.startsWith(DIRECTOR_PATH_PREFIX)) {
      if (method !== 'GET' && method !== 'HEAD') return sendEmpty(response, 405)
      return this.serveDirectorAsset(path, response, method === 'HEAD')
    }
    if (path.startsWith('/api/models/task/')) {
      const rest = path.slice('/api/models/task/'.length)
      const [rawId, action] = rest.split('/')
      if (!rawId) return sendJson(response, 404, { error: { code: 'MODEL_TASK_MISSING' } })
      if (method === 'GET') return this.queryTask(decodeURIComponent(rawId), response)
      if (method === 'POST' && (action === 'cancel' || action === 'resume')) {
        const raw = await readBody(request).catch(() => Buffer.alloc(0))
        const taskId = decodeURIComponent(rawId)
        if (this.localCanvasTasks.has(taskId)) {
          return this.forwardBody(request, response, raw)
        }
        return sendEmpty(response, 204)
      }
      return sendEmpty(response, 405)
    }
    return this.forward(request, response)
  }

  private async catalog(): Promise<{ channels: FreeCanvasChannel[] }> {
    const [providers, models] = await Promise.all([
      this.deps.providers.list(),
      this.deps.models.list()
    ])
    return buildFreeCanvasCatalog(providers, models)
  }

  /** Pi-Harness providers stay first; canvas-local channels follow unchanged. */
  private async mergedCatalog(
    localChannels?: unknown[]
  ): Promise<{ channels: FreeCanvasChannel[] }> {
    const [catalog, local] = await Promise.all([
      this.catalog(),
      localChannels ? Promise.resolve(localChannels) : this.upstreamChannels()
    ])
    const providerIds = new Set(catalog.channels.map((channel) => channel.id))
    const localOnly = local.filter((entry) => {
      const id = asRecord(entry)?.id
      return typeof id === 'string' && !providerIds.has(id)
    }) as FreeCanvasChannel[]
    return { channels: [...catalog.channels, ...localOnly] }
  }

  private async upstreamChannels(): Promise<unknown[]> {
    try {
      const result = await this.upstreamJson('GET', '/api/channels')
      return result.status < 400 ? readChannelList(result.body) : []
    } catch (error) {
      log.app.warn('free canvas channels read failed', {
        detail: redactSecretText(error instanceof Error ? error.message : String(error))
      })
      return []
    }
  }

  private async saveChannels(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const parsed = parseJson(await readBody(request).catch(() => Buffer.alloc(0)))
    const record = asRecord(parsed)
    const channels = Array.isArray(record?.channels) ? record.channels : null
    if (!channels || typeof record?.clientId !== 'string') {
      return sendJson(response, 400, { error: { code: 'STORAGE_INVALID' } })
    }
    const catalog = await this.catalog()
    const providerIds = new Set(catalog.channels.map((channel) => channel.id))
    // Provider channels are edited in Pi-Harness; only canvas-local channels
    // are persisted by the bundled workbench.
    const local = channels.filter((entry) => {
      const id = asRecord(entry)?.id
      return typeof id === 'string' && !providerIds.has(id)
    })
    const saved = await this.upstreamJson('PUT', '/api/channels', {
      channels: local,
      clientId: record.clientId
    })
    if (saved.status >= 400) {
      return sendJson(response, saved.status, saved.body ?? { error: { code: 'STORAGE_INVALID' } })
    }
    const savedBody = asRecord(saved.body)
    const savedChannels =
      savedBody && Array.isArray(savedBody.channels) ? savedBody.channels : local
    return sendJson(response, 200, await this.mergedCatalog(savedChannels))
  }

  private async isLocalChannelRequest(parsed: unknown, videoTask: boolean): Promise<boolean> {
    const record = asRecord(parsed)
    const request = videoTask ? asRecord(record?.request) : record
    const call = asRecord(request?.call)
    const groupId = call?.groupId
    if (typeof groupId !== 'string' || !groupId) return false
    if (await this.deps.providers.get(groupId)) return false
    const local = await this.upstreamChannels()
    return channelGroupIds(local).has(groupId)
  }

  private async upstreamJson(
    method: string,
    path: string,
    payload?: unknown
  ): Promise<{ status: number; body: unknown }> {
    const target = new URL(path, this.upstreamUrl())
    const body = payload === undefined ? undefined : Buffer.from(JSON.stringify(payload))
    const result = await new Promise<{ status: number; body: Buffer }>((resolve, reject) => {
      const headers: Record<string, string> = { host: target.host, accept: 'application/json' }
      if (body) {
        headers['content-type'] = 'application/json'
        headers['content-length'] = String(body.byteLength)
      }
      const outgoing = openUpstreamRequest(
        {
          hostname: target.hostname,
          port: target.port,
          path: `${target.pathname}${target.search}`,
          method,
          headers
        },
        (upstream) => {
          const chunks: Buffer[] = []
          upstream.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
          upstream.once('end', () =>
            resolve({ status: upstream.statusCode ?? 502, body: Buffer.concat(chunks) })
          )
          upstream.once('error', reject)
        }
      )
      outgoing.setTimeout(FORWARD_HEADERS_TIMEOUT_MS, () => {
        outgoing.destroy(new Error('The workbench did not answer in time'))
      })
      outgoing.once('error', reject)
      if (body) outgoing.write(body)
      outgoing.end()
    })
    let parsed: unknown
    if (result.body.byteLength) {
      try {
        parsed = JSON.parse(result.body.toString('utf8'))
      } catch {
        parsed = undefined
      }
    }
    return { status: result.status, body: parsed }
  }

  private forwardBody(
    request: IncomingMessage,
    response: ServerResponse,
    body: Buffer
  ): Promise<void> {
    return new Promise((resolve) => {
      const target = new URL(request.url ?? '/', this.upstreamUrl())
      const headers = forwardHeaders(request, target, target.host)
      headers['content-length'] = String(body.byteLength)
      const outgoing = openUpstreamRequest(
        {
          hostname: target.hostname,
          port: target.port,
          path: `${target.pathname}${target.search}`,
          method: request.method,
          headers
        },
        (upstream) => {
          response.writeHead(upstream.statusCode ?? 502, upstream.headers)
          upstream.pipe(response)
          upstream.once('end', resolve)
          upstream.once('error', resolve)
        }
      )
      outgoing.setTimeout(FORWARD_HEADERS_TIMEOUT_MS, () => {
        outgoing.destroy(new Error('The workbench did not answer in time'))
      })
      outgoing.once('error', (error) => {
        log.app.warn('free canvas proxy forward failed', {
          detail: redactSecretText(error.message)
        })
        sendJson(response, 502, { error: { code: 'MODEL_UNAVAILABLE' } })
        resolve()
      })
      if (body.byteLength) outgoing.write(body)
      outgoing.end()
    })
  }

  private async executeModel(raw: unknown, response: ServerResponse): Promise<void> {
    const record = raw as
      | {
          action?: unknown
          prompt?: unknown
          images?: unknown
          options?: Record<string, unknown>
          call?: { groupId?: unknown; model?: unknown }
        }
      | null
      | undefined
    const action = record?.action
    const groupId = record?.call?.groupId
    const model = record?.call?.model
    if (typeof groupId !== 'string' || typeof model !== 'string' || !groupId || !model)
      return sendJson(response, 400, { error: { code: 'MODEL_CONFIG_MISSING' } })

    if (action === 'image') {
      const outcome = await this.runImage(groupId, model, record).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error })
      )
      if (!outcome.ok) return sendJson(response, 502, { error: errorInfo(outcome.error) })
      return sendJson(response, 200, outcome.value)
    }
    if (action === 'video') {
      const outcome = await this.runVideo(groupId, model, record).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error })
      )
      if (!outcome.ok) return sendJson(response, 400, { error: errorInfo(outcome.error) })
      return sendJson(response, 200, outcome.value)
    }
    return sendJson(response, 400, { error: { code: 'MODEL_UNSUPPORTED' } })
  }

  private async runImage(
    groupId: string,
    model: string,
    record: { prompt?: unknown; images?: unknown; options?: Record<string, unknown> }
  ): Promise<{ mimeType: string; base64: string }> {
    const provider = await this.deps.providers.get(groupId)
    if (!provider || !isUsableProvider(provider))
      throw new ValidationError('The free canvas provider is not configured.')
    const prompt = typeof record.prompt === 'string' ? record.prompt.trim() : ''
    if (!prompt) throw new ValidationError('The free canvas image prompt is empty.')
    const models = await this.deps.models.list()
    const entry = models.find((item) => item.providerId === groupId && item.modelId === model)
    if (!entry || !isImageGenerationModel(entry))
      throw new ValidationError('The selected model is not an image model.')
    const reference = referenceData(record.images)
    const options = record.options ?? {}
    const result = await this.deps.providers.invokeImageModel({
      providerKey: groupId,
      modelId: model,
      prompt,
      size: toImageSize(options.size),
      quality: toImageQuality(options.quality),
      ...(reference ? { sourceImage: { ...reference, fileName: 'reference.png' } } : {})
    })
    return { mimeType: result.mimeType, base64: result.base64 }
  }

  private async runVideo(
    groupId: string,
    model: string,
    record: { prompt?: unknown; images?: unknown; options?: Record<string, unknown> }
  ): Promise<Record<string, unknown>> {
    const provider = await this.deps.providers.get(groupId)
    if (!provider || !isUsableProvider(provider))
      throw new ValidationError('The free canvas provider is not configured.')
    const prompt = typeof record.prompt === 'string' ? record.prompt.trim() : ''
    if (!prompt) throw new ValidationError('The free canvas video prompt is empty.')
    const models = await this.deps.models.list()
    const entry = models.find((item) => item.providerId === groupId && item.modelId === model)
    if (!entry || !isVideoStudioModel(entry))
      throw new ValidationError('The selected model is not a video model.')
    const reference = referenceData(record.images)
    const options = record.options ?? {}
    const seconds = typeof options.seconds === 'number' ? Math.round(options.seconds) : undefined
    const size = typeof options.size === 'string' ? options.size : undefined
    const resolution = typeof options.resolution === 'string' ? options.resolution : undefined
    const ratio =
      typeof options.ratio === 'string' && options.ratio !== 'adaptive' ? options.ratio : undefined
    const generateAudio =
      typeof options.generateAudio === 'boolean' ? options.generateAudio : undefined
    const result = await this.deps.video.generate({
      providerKey: groupId,
      modelId: model,
      mode: reference ? 'i2v' : 't2v',
      prompt,
      ...(seconds && seconds >= 2 && seconds <= 30 ? { duration: seconds } : {}),
      ...(size && /^\d+x\d+$/.test(size) ? { size } : {}),
      ...(resolution && /^\d{3,4}p$/i.test(resolution) ? { resolution } : {}),
      ...(ratio ? { aspectRatio: ratio } : {}),
      ...(generateAudio === undefined ? {} : { generateAudio }),
      ...(reference ? { sourceImage: { ...reference, fileName: 'reference.png' } } : {})
    })
    return this.describeTask(result.task)
  }

  private async submitTask(raw: unknown, response: ServerResponse): Promise<void> {
    const record = raw as
      | {
          taskId?: unknown
          request?: {
            action?: unknown
            prompt?: unknown
            images?: unknown
            options?: Record<string, unknown>
            call?: { groupId?: unknown; model?: unknown }
          } & Record<string, unknown>
        }
      | null
      | undefined
    const taskId = typeof record?.taskId === 'string' ? record.taskId : null
    const request = record?.request
    if (!taskId || !request || typeof request.action !== 'string')
      return sendJson(response, 400, { error: { code: 'MODEL_CONFIG_MISSING' } })
    if (request.action !== 'video')
      return sendJson(response, 400, { error: { code: 'MODEL_UNSUPPORTED' } })
    const groupId = request.call?.groupId
    const model = request.call?.model
    if (typeof groupId !== 'string' || typeof model !== 'string')
      return sendJson(response, 400, { error: { code: 'MODEL_CONFIG_MISSING' } })
    const outcome = await this.runVideo(groupId, model, request).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error })
    )
    if (!outcome.ok) return sendJson(response, 400, { error: errorInfo(outcome.error) })
    const submitted = outcome.value
    const operationId = typeof submitted.taskId === 'string' ? submitted.taskId : taskId
    return sendJson(response, 200, {
      taskId: operationId,
      action: 'video',
      status: submitted.status,
      model,
      ...(submitted.result ? { result: submitted.result } : {}),
      ...(submitted.message ? { message: submitted.message } : {}),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      revision: `cv-${operationId}`
    })
  }

  private async queryTask(taskId: string, response: ServerResponse): Promise<void> {
    const outcome = await this.deps.video.query(taskId).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error })
    )
    if (outcome.ok) return sendJson(response, 200, this.describeTask(outcome.value.task))
    if (outcome.error instanceof NotFoundError) {
      // Canvas-local channel tasks live in the bundled workbench task store.
      try {
        const forwarded = await this.upstreamJson(
          'GET',
          `/api/models/task/${encodeURIComponent(taskId)}`
        )
        return sendJson(
          response,
          forwarded.status,
          forwarded.body ?? { error: { code: 'MODEL_TASK_MISSING' } }
        )
      } catch {
        return sendJson(response, 404, { error: { code: 'MODEL_TASK_MISSING' } })
      }
    }
    return sendJson(response, 404, { error: errorInfo(outcome.error) })
  }

  private describeTask(task: {
    operationId: string
    status: string
    error?: string | null
    message?: string | null
    mediaUrl?: string | null
    updatedAt?: number
  }): Record<string, unknown> {
    if (task.status === 'completed' && task.mediaUrl)
      return canvasTask(task.operationId, 'completed', {
        result: { url: task.mediaUrl, mimeType: 'video/mp4' }
      })
    if (task.status === 'failed' || task.status === 'cancelled')
      return canvasTask(task.operationId, 'failed', {
        message: task.error ?? task.message ?? undefined
      })
    return canvasTask(task.operationId, 'pending')
  }

  /** Serves the bundled 3D director page and its assets from the local app resources. */
  private async serveDirectorAsset(
    requestPath: string,
    response: ServerResponse,
    headOnly: boolean
  ): Promise<void> {
    const root = this.directorAssetsDirectory
    if (!root) return sendEmpty(response, 404)
    let relativePath: string
    try {
      relativePath = decodeURIComponent(
        requestPath === '/director' ? 'index.html' : requestPath.slice(DIRECTOR_PATH_PREFIX.length)
      )
    } catch {
      return sendEmpty(response, 400)
    }
    if (!relativePath) relativePath = 'index.html'
    if (relativePath.includes('\0') || relativePath.split('/').some((part) => part === '..')) {
      return sendEmpty(response, 404)
    }
    const resolvedRoot = path.resolve(root)
    const filePath = path.resolve(resolvedRoot, relativePath)
    if (!filePath.startsWith(resolvedRoot + path.sep)) return sendEmpty(response, 404)
    try {
      const data = await readFile(filePath)
      const contentType =
        DIRECTOR_CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
      response.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': String(data.byteLength),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      })
      response.end(headOnly ? undefined : data)
    } catch {
      sendEmpty(response, 404)
    }
  }

  /**
   * The workbench script is served through the proxy so the merged 3D director
   * node and the removed plugin settings tab apply without touching the bundled
   * package files. The upstream body is requested uncompressed before patching.
   */
  private forwardPatchedCanvasBundle(
    request: IncomingMessage,
    response: ServerResponse
  ): Promise<void> {
    return new Promise((resolve) => {
      const target = new URL(request.url ?? '/', this.upstreamUrl())
      const headers = forwardHeaders(request, target, target.host)
      headers['accept-encoding'] = 'identity'
      delete headers['if-none-match']
      delete headers['if-modified-since']
      const fail = (): void => {
        log.app.warn('free canvas bundle forward failed')
        sendJson(response, 502, { error: { code: 'MODEL_UNAVAILABLE' } })
        resolve()
      }
      const outgoing = openUpstreamRequest(
        {
          hostname: target.hostname,
          port: target.port,
          path: `${target.pathname}${target.search}`,
          method: 'GET',
          headers
        },
        (upstream) => {
          const chunks: Buffer[] = []
          upstream.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
          upstream.once('end', () => {
            const status = upstream.statusCode ?? 502
            const original = Buffer.concat(chunks)
            if (status !== 200) {
              response.writeHead(status, upstream.headers)
              response.end(original)
              resolve()
              return
            }
            const source = original.toString('utf8')
            const patch = patchCanvasBundle(source)
            if (!patch.pluginTabRemoved && !this.patchAnchorWarned) {
              this.patchAnchorWarned = true
              log.app.warn('free canvas bundle patch anchors missing')
            }
            const body = Buffer.from(patch.source, 'utf8')
            const responseHeaders: OutgoingHttpHeaders = { ...upstream.headers }
            delete responseHeaders['content-encoding']
            delete responseHeaders['content-length']
            delete responseHeaders['etag']
            delete responseHeaders['transfer-encoding']
            responseHeaders['content-length'] = String(body.byteLength)
            responseHeaders['cache-control'] = 'no-store'
            response.writeHead(status, responseHeaders)
            response.end(body)
            resolve()
          })
          upstream.once('error', fail)
          upstream.setTimeout(FORWARD_IDLE_TIMEOUT_MS, () => {
            upstream.destroy(new Error('The workbench bundle download stalled'))
          })
        }
      )
      outgoing.setTimeout(FORWARD_HEADERS_TIMEOUT_MS, () => {
        outgoing.destroy(new Error('The workbench did not answer in time'))
      })
      outgoing.once('error', fail)
      outgoing.end()
    })
  }

  private forward(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body =
      request.method === 'GET' || request.method === 'HEAD'
        ? Promise.resolve(Buffer.alloc(0))
        : readBody(request, MAX_REQUEST_BODY_BYTES)
    return body.then(
      (bytes) =>
        new Promise<void>((resolve) => {
          const target = new URL(request.url ?? '/', this.upstreamUrl())
          const headers = forwardHeaders(request, target, target.host)
          if (bytes.byteLength) headers['content-length'] = String(bytes.byteLength)
          const outgoing = openUpstreamRequest(
            {
              hostname: target.hostname,
              port: target.port,
              path: `${target.pathname}${target.search}`,
              method: request.method,
              headers
            },
            (upstream) => {
              response.writeHead(upstream.statusCode ?? 502, upstream.headers)
              upstream.pipe(response)
              upstream.once('end', resolve)
              upstream.once('error', resolve)
              upstream.setTimeout(FORWARD_IDLE_TIMEOUT_MS, () => {
                upstream.destroy(new Error('The workbench response stalled'))
              })
            }
          )
          outgoing.setTimeout(FORWARD_HEADERS_TIMEOUT_MS, () => {
            outgoing.destroy(new Error('The workbench did not answer in time'))
          })
          outgoing.once('error', (error) => {
            log.app.warn('free canvas proxy forward failed', {
              detail: redactSecretText(error.message)
            })
            sendJson(response, 502, { error: { code: 'MODEL_UNAVAILABLE' } })
            resolve()
          })
          if (bytes.byteLength) outgoing.write(bytes)
          outgoing.end()
        }),
      () => {
        sendJson(response, 413, { error: { code: 'MODEL_CONFIG_MISSING' } })
      }
    )
  }
}
