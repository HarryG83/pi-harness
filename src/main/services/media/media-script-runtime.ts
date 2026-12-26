/**
 * Media call script runtime (Main process).
 *
 * Reference: infinite-canvas `packages/model-runtime/src/script.ts`. A script
 * is one editable JS source with `async function main(params)` (and an optional
 * `validate(params)`). It runs here, never in the renderer, and reaches the
 * network only through the `utils` host this module builds: provider headers,
 * Bearer auth, cancellation, timeouts, the image host and request tracing all
 * stay in Main, so a script can change the wire shape but never the discipline.
 */

import type {
  MediaScriptCapability,
  ScriptSourceImage
} from '@shared/media-scripts/types'
import { MAX_MEDIA_SCRIPT_BYTES } from '@shared/media-scripts/types'
import {
  uploadReferenceImage,
  type ReferenceImageUploader
} from '../../agent-settings/reference-image-upload'

/** An upstream HTTP failure; scripts may inspect `status` and `data`. */
export class MediaScriptHttpError extends Error {
  constructor(
    readonly status: number,
    readonly data: unknown,
    /** Raw response text, kept so callers can classify provider errors. */
    readonly body: string,
    message: string,
    /** Lower-cased response headers (retry-after and friends). */
    readonly headers: Record<string, string> = {}
  ) {
    super(message)
    this.name = 'MediaScriptHttpError'
  }
}

export interface ScriptRequestTrace {
  method: string
  /** Credential-free request URL. */
  url: string
  /** Field names only: never values, prompts or base64 images. */
  fields: string[] | null
  form: 'json' | 'multipart' | null
  status?: number
}

export interface MediaScriptRuntime {
  fetchImpl?: typeof fetch
  /** Provider-configured fixed headers. */
  headers?: Record<string, string>
  /** Whether `Authorization: Bearer <apiKey>` belongs on these requests. */
  authHeader?: boolean
  apiKey?: string | null
  /** Paid request timeout in ms (`video.timeoutMs` / provider timeout). */
  timeoutMs?: number
  signal?: AbortSignal
  imageHost?: ReferenceImageUploader
  onRequest?: (trace: ScriptRequestTrace) => void
}

export interface MediaScriptRequest {
  source: string
  capability: MediaScriptCapability
  model: string
  /** API root without a trailing slash. */
  baseUrl: string
  prompt?: string
  images?: string[]
  videos?: string[]
  audios?: string[]
  sourceImages?: ScriptSourceImage[]
  options?: Record<string, unknown>
  taskId?: string
  config?: unknown
  runtime: MediaScriptRuntime
}

interface CompiledScript {
  main?: (params: Record<string, unknown>) => Promise<unknown>
  validate?: (params: Record<string, unknown>) => unknown
}

/** Compiles one script source; no network and no store access happens here. */
export function compileMediaScript(source: string): CompiledScript {
  if (typeof source !== 'string' || !source.trim()) throw new Error('SCRIPT_ENTRY_REQUIRED')
  if (Buffer.byteLength(source, 'utf8') > MAX_MEDIA_SCRIPT_BYTES)
    throw new Error('SCRIPT_TOO_LARGE')
  const factory = new Function(
    `"use strict";\n${source}\nreturn { main: typeof main === "function" ? main : undefined, validate: typeof validate === "function" ? validate : undefined };`
  ) as () => CompiledScript
  const compiled = factory()
  if (typeof compiled.main !== 'function') throw new Error('SCRIPT_ENTRY_REQUIRED')
  return compiled
}

function scriptParams(request: MediaScriptRequest, utils: Record<string, unknown>) {
  return {
    capability: request.capability,
    model: request.model,
    baseUrl: request.baseUrl.replace(/\/+$/, ''),
    apiKey: request.runtime.apiKey ?? null,
    prompt: request.prompt ?? '',
    images: request.images ?? [],
    videos: request.videos ?? [],
    audios: request.audios ?? [],
    sourceImages: request.sourceImages ?? [],
    options: request.options ?? {},
    taskId: request.taskId,
    config: request.config,
    signal: request.runtime.signal,
    utils
  }
}

/**
 * Runs the script's optional `validate(params)` without any network access.
 * Returns the error strings it reported; a script without one reports nothing.
 */
export async function validateMediaScript(request: MediaScriptRequest): Promise<string[]> {
  const compiled = compileMediaScript(request.source)
  if (typeof compiled.validate !== 'function') return []
  const result = await compiled.validate(
    scriptParams(request, Object.freeze({}) as Record<string, unknown>)
  )
  return Array.isArray(result)
    ? result.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
    : []
}

/** Executes `main(params)` with the host `utils` and returns its raw result. */
export async function runMediaScript(request: MediaScriptRequest): Promise<unknown> {
  const compiled = compileMediaScript(request.source)
  if (typeof compiled.main !== 'function') throw new Error('SCRIPT_ENTRY_REQUIRED')
  const utils = createHostUtils(request)
  return await compiled.main(scriptParams(request, utils) as Record<string, unknown>)
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  const needle = name.toLowerCase()
  return Object.keys(headers).some((key) => key.toLowerCase() === needle)
}

function removeHeader(headers: Record<string, string>, name: string): void {
  const needle = name.toLowerCase()
  for (const key of Object.keys(headers)) if (key.toLowerCase() === needle) delete headers[key]
}

/** Diagnostics show the endpoint, never a credential carried in the query. */
export function stripCredentialQuery(raw: string): string {
  try {
    const url = new URL(raw)
    for (const name of [...url.searchParams.keys()])
      if (/key|token|secret|password|signature|auth/i.test(name)) url.searchParams.delete(name)
    return url.toString()
  } catch {
    return raw.replace(/\?.*$/, '')
  }
}

interface ScriptRequestConfig {
  method?: string
  url?: string
  headers?: Record<string, string>
  data?: unknown
  params?: Record<string, unknown>
  timeout?: number
  responseType?: 'json' | 'text' | 'blob' | 'status'
  /** `false` skips the automatic provider Authorization header. */
  auth?: boolean
}

function createHostUtils(scriptRequest: MediaScriptRequest): Record<string, unknown> {
  const runtime = scriptRequest.runtime
  const fetchImpl = runtime.fetchImpl ?? fetch
  const base = scriptRequest.baseUrl.replace(/\/+$/, '')

  const toUrl = (path: string): string => {
    const value = String(path ?? '')
    if (/^https?:\/\//i.test(value)) return value
    if (!value) return base
    return `${base}${value.startsWith('/') ? value : `/${value}`}`
  }

  const baseHeaders = (auth: boolean): Record<string, string> => {
    const headers: Record<string, string> = { ...(runtime.headers ?? {}) }
    if (
      auth &&
      runtime.apiKey &&
      runtime.authHeader !== false &&
      !hasHeader(headers, 'authorization')
    ) {
      headers.Authorization = `Bearer ${runtime.apiKey}`
    }
    return headers
  }

  const timeoutBucket = (explicit: number | undefined): number | undefined => {
    if (explicit === undefined) return runtime.timeoutMs
    if (runtime.timeoutMs === undefined) return explicit
    return Math.min(explicit, runtime.timeoutMs)
  }

  const request = async (config: ScriptRequestConfig): Promise<unknown> => {
    const method = String(config.method ?? 'get').toUpperCase()
    const target = toUrl(config.url ?? '')
    const query = new URLSearchParams()
    if (config.params && typeof config.params === 'object') {
      for (const [name, value] of Object.entries(config.params)) {
        if (value === undefined || value === null) continue
        query.append(name, String(value))
      }
    }
    const url = query.toString()
      ? `${target}${target.includes('?') ? '&' : '?'}${query.toString()}`
      : target

    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...baseHeaders(config.auth !== false),
      ...(config.headers ?? {})
    }
    let body: BodyInit | undefined
    let fields: string[] | null = null
    let form: 'json' | 'multipart' | null = null
    if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
      body = config.data
      // The runtime owns the boundary-carrying Content-Type for a FormData body.
      removeHeader(headers, 'content-type')
      fields = [...new Set([...config.data.keys()])]
      form = 'multipart'
    } else if (config.data !== undefined && config.data !== null) {
      if (!hasHeader(headers, 'content-type')) headers['Content-Type'] = 'application/json'
      if (typeof config.data === 'string') {
        body = config.data
        fields = jsonFieldNames(config.data)
      } else {
        body = JSON.stringify(config.data)
        fields =
          config.data && typeof config.data === 'object' && !Array.isArray(config.data)
            ? Object.keys(config.data as Record<string, unknown>)
            : []
      }
      form = 'json'
    } else if (method !== 'GET' && method !== 'HEAD') {
      fields = []
      form = 'json'
    }
    if (!hasHeader(headers, 'accept')) headers.Accept = 'application/json'

    const controller = new AbortController()
    const timeoutMs = timeoutBucket(config.timeout)
    const timer =
      timeoutMs !== undefined && timeoutMs > 0
        ? setTimeout(() => controller.abort(timeoutError()), timeoutMs)
        : undefined
    const unbind = bindAbort(runtime.signal, controller)
    const trace: ScriptRequestTrace = {
      method,
      url: stripCredentialQuery(url),
      fields,
      form
    }
    try {
      if (runtime.signal?.aborted) throw abortError()
      let response: Response
      try {
        response = await fetchImpl(url, {
          method,
          headers,
          body,
          signal: controller.signal,
          redirect: 'follow'
        })
      } catch (failure) {
        runtime.onRequest?.(trace)
        throw transportError(failure, controller.signal, runtime.signal)
      }
      trace.status = response.status
      if (config.responseType === 'status') {
        await response.body?.cancel().catch(() => undefined)
        if (!response.ok) {
          runtime.onRequest?.(trace)
          throw new MediaScriptHttpError(
            response.status,
            undefined,
            '',
            `HTTP ${response.status}`,
            lowerCaseHeaders(response.headers)
          )
        }
        runtime.onRequest?.(trace)
        return {
          status: response.status,
          headers: Object.fromEntries(response.headers.entries())
        }
      }
      if (config.responseType === 'blob') {
        if (!response.ok) {
          const text = await response.text().catch(() => '')
          runtime.onRequest?.(trace)
          throw httpError(response.status, text, lowerCaseHeaders(response.headers))
        }
        const bytes = await response.arrayBuffer()
        runtime.onRequest?.(trace)
        return new Blob([bytes], { type: response.headers.get('content-type') ?? '' })
      }
      const text = await response.text()
      if (!response.ok) {
        runtime.onRequest?.(trace)
        throw httpError(response.status, text, lowerCaseHeaders(response.headers))
      }
      runtime.onRequest?.(trace)
      if (config.responseType === 'text') return text
      if (!text) return null
      try {
        return JSON.parse(text) as unknown
      } catch {
        throw new Error('The provider returned a non-JSON answer')
      }
    } finally {
      if (timer) clearTimeout(timer)
      unbind()
    }
  }

  const httpUtils = {
    url: (path: string) => toUrl(path),
    get: (path: string, opts: Partial<ScriptRequestConfig> = {}) =>
      request({ ...opts, method: 'get', url: path }),
    post: (path: string, body?: unknown, opts: Partial<ScriptRequestConfig> = {}) =>
      request({ ...opts, method: 'post', url: path, data: body })
  }

  return {
    url: httpUtils.url,
    http: httpUtils,
    request,
    sleep: (ms: number) => sleep(ms, runtime.signal),
    poll: createPoll(runtime.signal),
    toBlob: async (source: string | Blob) => {
      const { bytes, mimeType } = await readBytes(source, runtime, fetchImpl)
      return new Blob([bytes], { type: mimeType || 'application/octet-stream' })
    },
    toDataUrl: async (source: string | Blob) => {
      if (typeof source === 'string' && source.startsWith('data:')) return source
      const { bytes, mimeType } = await readBytes(source, runtime, fetchImpl)
      return `data:${mimeType || 'application/octet-stream'};base64,${Buffer.from(bytes).toString('base64')}`
    },
    toPublicUrl: async (source: string | Blob) => {
      if (typeof source === 'string' && /^https?:\/\//i.test(source)) return source
      let dataUrl: string
      if (typeof source === 'string' && source.startsWith('data:')) {
        dataUrl = source
      } else {
        const { bytes, mimeType } = await readBytes(source, runtime, fetchImpl)
        dataUrl = `data:${mimeType || 'application/octet-stream'};base64,${Buffer.from(bytes).toString('base64')}`
      }
      const parsed = parseDataUrl(dataUrl)
      if (!parsed) return dataUrl
      // Hosting is an explicit setting; an upload failure is surfaced to the
      // caller instead of silently sending base64 the user did not configure.
      const uploaded = await uploadReferenceImage(runtime.imageHost, {
        base64: parsed.base64,
        mimeType: parsed.mimeType,
        name: 'reference'
      })
      return uploaded ?? dataUrl
    }
  }
}

function jsonFieldNames(text: string): string[] | null {
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      return Object.keys(parsed as Record<string, unknown>)
  } catch {
    /* a body that is not JSON carries no field names to report */
  }
  return null
}

function parseDataUrl(value: string): { mimeType: string; base64: string } | null {
  const match = /^data:([^;,]+)?;base64,(.*)$/s.exec(value)
  if (!match) return null
  return {
    mimeType: match[1]?.trim() || 'application/octet-stream',
    base64: match[2] ?? ''
  }
}

async function readBytes(
  source: string | Blob,
  runtime: MediaScriptRuntime,
  fetchImpl: typeof fetch
): Promise<{ bytes: Uint8Array<ArrayBuffer>; mimeType: string }> {
  if (typeof Blob !== 'undefined' && source instanceof Blob) {
    return { bytes: new Uint8Array(await source.arrayBuffer()), mimeType: source.type }
  }
  const value = String(source)
  const parsed = parseDataUrl(value)
  if (parsed) {
    const bytes = new Uint8Array(Buffer.from(parsed.base64, 'base64'))
    return { bytes, mimeType: parsed.mimeType }
  }
  if (/^https?:\/\//i.test(value)) {
    const controller = new AbortController()
    const unbind = bindAbort(runtime.signal, controller)
    try {
      const response = await fetchImpl(value, { signal: controller.signal })
      if (!response.ok) throw new Error(`Failed to read media (HTTP ${response.status})`)
      return {
        bytes: new Uint8Array(await response.arrayBuffer()),
        mimeType: response.headers.get('content-type')?.split(';')[0]?.trim() ?? ''
      }
    } finally {
      unbind()
    }
  }
  throw new Error('Unsupported media source')
}

function lowerCaseHeaders(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {}
  headers.forEach((value, name) => {
    result[name.toLowerCase()] = value
  })
  return result
}

function httpError(
  status: number,
  text: string,
  headers: Record<string, string> = {}
): MediaScriptHttpError {
  let data: unknown = text
  try {
    data = JSON.parse(text) as unknown
  } catch {
    /* keep the raw text as the body */
  }
  const detail = summarizeErrorBody(data, text)
  return new MediaScriptHttpError(
    status,
    data,
    text,
    detail ? `HTTP ${status}: ${detail}` : `HTTP ${status}`,
    headers
  )
}

function summarizeErrorBody(data: unknown, text: string): string {
  if (data && typeof data === 'object') {
    const record = data as { error?: unknown; message?: unknown }
    const error = record.error
    if (typeof error === 'string' && error) return error
    if (error && typeof error === 'object') {
      const message = (error as { message?: unknown }).message
      if (typeof message === 'string' && message) return message
    }
    if (typeof record.message === 'string' && record.message) return record.message
  }
  const trimmed = text.trim()
  if (!trimmed || trimmed.startsWith('<')) return ''
  return trimmed.slice(0, 300)
}

function abortError(): Error {
  const error = new Error('This operation was aborted')
  error.name = 'AbortError'
  return error
}

function timeoutError(): Error {
  const error = new Error('This operation was aborted')
  error.name = 'AbortError'
  return error
}

function transportError(
  failure: unknown,
  requestSignal: AbortSignal,
  parent?: AbortSignal
): Error {
  if (requestSignal.aborted) {
    // A timeout and a caller cancellation both abort the request; keep the
    // AbortError name so callers can tell them apart from network failures.
    return abortError()
  }
  if (parent?.aborted) return abortError()
  if (failure instanceof Error) return failure
  return new Error(String(failure))
}

function bindAbort(parent: AbortSignal | undefined, controller: AbortController): () => void {
  if (!parent) return () => undefined
  if (parent.aborted) {
    controller.abort()
    return () => undefined
  }
  const onAbort = () => controller.abort()
  parent.addEventListener('abort', onAbort, { once: true })
  return () => parent.removeEventListener('abort', onAbort)
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError())
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    function onAbort(): void {
      clearTimeout(timer)
      reject(abortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function createPoll(signal?: AbortSignal) {
  return async function poll<T, R>(
    request: () => Promise<T>,
    extract: (value: T) => R | null | undefined | false,
    options?: { intervalMs?: number; timeoutMs?: number }
  ): Promise<R> {
    const intervalMs = options?.intervalMs ?? 2500
    const timeoutMs = options?.timeoutMs ?? 300_000
    const deadline = performance.now() + timeoutMs
    for (;;) {
      if (signal?.aborted) throw abortError()
      const result = extract(await request())
      if (result !== null && result !== undefined && result !== false) return result
      if (performance.now() >= deadline) throw new Error('插件轮询超时，请检查调用脚本或稍后重试')
      await sleep(intervalMs, signal)
    }
  }
}
