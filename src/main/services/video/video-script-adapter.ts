/**
 * Video call script adapter — the bridge between VideoService and the script
 * layer (`@shared/media-scripts/video`). It owns no vendor knowledge of its
 * own: create, status and probe are all run by a script, and this module only
 * normalizes inputs/results, enforces the read-only probe rule and keeps the
 * request trace the task record needs.
 *
 * Reference: infinite-canvas `packages/model-runtime/src/execute.ts`.
 */

import type { ReferenceImageUploader } from '../../agent-settings/reference-image-upload'
import {
  findLibraryScript,
  findMediaScript,
  type MediaScriptLibrary
} from '@shared/media-scripts'
import type { ScriptSourceImage } from '@shared/media-scripts/types'
import type {
  OpenAiVideoReferenceForm,
  VideoCustomJsonConfig,
  VideoModelMedia,
  VideoParameterName,
  VideoParameterValue,
  VideoProtocolId,
  VideoSubmitShape,
  VideoUpstreamStatus
} from '@shared/video/types'
import { VIDEO_PROTOCOL_IDS } from '@shared/video/types'
import { inferVideoProtocol } from '@shared/models/video-model'
import { ValidationError } from '../errors'
import {
  MediaScriptHttpError,
  runMediaScript,
  validateMediaScript,
  type MediaScriptRequest,
  type ScriptRequestTrace
} from '../media/media-script-runtime'

export interface VideoScriptRoute {
  /** Builtin script id or a user script id configured on the model. */
  scriptId: string
  /** Resolved script source used for this call (builtin text or custom). */
  source: string
  /** API root, no trailing slash. */
  baseUrl: string
  modelId: string
  apiKey: string | null
  /** Provider headers (fixed, user-visible). */
  headers: Record<string, string>
  authHeader: boolean
  /** The provider is meant to run without a credential (local endpoints). */
  localNoAuth?: boolean
  /** Resolved paid-request timeout (create/status); set by VideoService. */
  timeoutMs?: number
  customJson?: VideoCustomJsonConfig
  /** How `openai-videos` carries the reference image; absent means `json`. */
  openaiReference?: OpenAiVideoReferenceForm
  imageHost?: ReferenceImageUploader
  fetchImpl?: typeof fetch
}

export interface ResolvedVideoScript {
  scriptId: string
  source: string
}

export interface VideoScriptInput {
  prompt: string
  parameters: Partial<Record<VideoParameterName, VideoParameterValue>>
  /** `data:<mime>;base64,...` for image-to-video. */
  sourceImageDataUrl?: string
  /** Public image-host URL for the same reference; preferred where a URL is accepted. */
  sourceImageUrl?: string | null
  sourceImage?: { mimeType: string; base64: string; fileName: string }
  watermark?: boolean
  /** frames (first/last frame) or reference (scene reference); undefined keeps legacy heuristics. */
  videoMode?: 'frames' | 'reference'
}

export interface VideoScriptQueryOutcome {
  status: VideoUpstreamStatus
  progress: number | null
  resultUrl: string | null
  /** The result URL is a vendor endpoint that must be fetched with credentials. */
  resultRequiresAuth: boolean
  /** Extra headers the download needs (for example `Accept: video/*`). */
  resultHeaders?: Record<string, string>
  /** Direct result URL from the poll payload; tried only when the primary download fails. */
  fallbackResultUrl: string | null
  error: string | null
  /** The upstream answered that this task does not exist (probe classification). */
  notFound: boolean
}

export interface VideoProbeOutcome {
  rejection: 'rejected' | 'unreadable'
  httpStatus: number
  /** Sanitized status endpoint; never carries a credential. */
  endpoint: string
}

/**
 * Which script a model uses: explicit `scriptId` → legacy `protocol` (the
 * builtin script ids are the protocol ids) → inferred from the provider
 * endpoint → `openai-videos`. A model may replace the source with `script`.
 */
export function resolveVideoScript(
  media: VideoModelMedia | undefined,
  baseUrl: string | null,
  library?: MediaScriptLibrary
): ResolvedVideoScript {
  const custom = media?.script?.trim()
  const declared = media?.scriptId ?? media?.protocol
  if (declared !== undefined && declared !== null && declared !== '') {
    if (
      media?.scriptId === undefined &&
      !isLegacyProtocolId(declared) &&
      !findLibraryScript(declared, 'video', library)
    ) {
      throw new ValidationError(
        `This model is set to the "${declared}" video protocol, which this build no longer provides. Choose a video protocol in its media settings.`
      )
    }
    const entry = findLibraryScript(declared, 'video', library)
    if (!entry && !custom) {
      throw new ValidationError(
        `This model is set to the "${declared}" video script, which this build no longer provides. Choose a video script in its media settings.`
      )
    }
    return { scriptId: declared, source: custom || entry!.source }
  }
  const inferred = inferVideoProtocol(baseUrl)
  const entry = findLibraryScript(inferred, 'video', library) ?? findMediaScript(inferred, 'video')
  return { scriptId: inferred, source: custom || entry!.source }
}

function isLegacyProtocolId(value: string): value is VideoProtocolId {
  return (VIDEO_PROTOCOL_IDS as readonly string[]).includes(value)
}

function scriptOptions(input: VideoScriptInput | undefined): Record<string, unknown> {
  const parameters = input?.parameters ?? {}
  return {
    seconds: parameters.duration,
    size: parameters.size,
    resolution: parameters.resolution,
    ratio: parameters.aspectRatio,
    generateAudio: parameters.generateAudio,
    seed: parameters.seed,
    watermark: input?.watermark,
    mode: input?.videoMode
  }
}

function sourceImageList(input: VideoScriptInput | undefined): {
  refs: string[]
  files: ScriptSourceImage[]
} {
  if (!input?.sourceImageDataUrl) return { refs: [], files: [] }
  const ref = input.sourceImageUrl || input.sourceImageDataUrl
  const files: ScriptSourceImage[] = [
    {
      dataUrl: input.sourceImageDataUrl,
      mimeType: input.sourceImage?.mimeType ?? 'image/png',
      fileName: input.sourceImage?.fileName ?? 'reference.png'
    }
  ]
  return { refs: [ref], files }
}

function scriptConfig(route: VideoScriptRoute): Record<string, unknown> | undefined {
  const config: Record<string, unknown> = {}
  if (route.customJson) config.customJson = route.customJson
  if (route.openaiReference) config.openaiReference = route.openaiReference
  return Object.keys(config).length ? config : undefined
}

function buildRequest(
  route: VideoScriptRoute,
  input: VideoScriptInput | undefined,
  extra: {
    prompt?: string
    taskId?: string
    onRequest?: (trace: ScriptRequestTrace) => void
    signal?: AbortSignal
  }
): MediaScriptRequest {
  const { refs, files } = sourceImageList(input)
  return {
    source: route.source,
    capability: 'video',
    model: route.modelId,
    baseUrl: route.baseUrl,
    prompt: extra.prompt ?? '',
    images: refs,
    videos: [],
    audios: [],
    sourceImages: files,
    options: input ? scriptOptions(input) : {},
    taskId: extra.taskId,
    config: scriptConfig(route),
    runtime: {
      fetchImpl: route.fetchImpl,
      headers: route.headers,
      authHeader: route.authHeader,
      apiKey: route.apiKey,
      timeoutMs: route.timeoutMs,
      signal: extra.signal,
      imageHost: route.imageHost,
      onRequest: extra.onRequest
    }
  }
}

/** Pre-flight parameter checks a script declares (no network, no cost). */
export async function validateVideoScript(
  route: VideoScriptRoute,
  input: VideoScriptInput
): Promise<string[]> {
  return await validateMediaScript(buildRequest(route, input, { prompt: input.prompt }))
}

export interface VideoCreateOutcome {
  taskId: string | null
  status: VideoUpstreamStatus
  /** Field names the create request actually carried; null before one was sent. */
  submit: VideoSubmitShape | null
  /** The failure that ended the create request, when it failed. */
  error?: unknown
}

/** Sends the one paid create request through the script. Never retried here. */
export async function runVideoCreate(
  route: VideoScriptRoute,
  input: VideoScriptInput,
  cancellation?: AbortSignal
): Promise<VideoCreateOutcome> {
  let submit: VideoSubmitShape | null = null
  const onRequest = (trace: ScriptRequestTrace): void => {
    if (submit || trace.fields === null || trace.form === null) return
    submit = { form: trace.form, fields: trace.fields }
  }
  let raw: unknown
  try {
    raw = await runMediaScript(
      buildRequest(route, input, { prompt: input.prompt, onRequest, signal: cancellation })
    )
  } catch (error) {
    return { taskId: null, status: 'unknown', submit, error }
  }
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  if (!record) return { taskId: null, status: 'unknown', submit }
  const id = typeof record.id === 'string' && record.id.trim() ? record.id.trim() : null
  const status: VideoUpstreamStatus = isUpstreamStatus(record.status) ? record.status : 'unknown'
  return { taskId: id, status, submit }
}

/** One read-only status read through the script. */
export async function runVideoQuery(
  route: VideoScriptRoute,
  taskId: string,
  cancellation?: AbortSignal,
  onRequest?: (trace: ScriptRequestTrace) => void
): Promise<VideoScriptQueryOutcome> {
  const raw = await runMediaScript(
    buildRequest(route, undefined, { taskId, signal: cancellation, onRequest })
  )
  return normalizeQueryOutcome(raw)
}

function isUpstreamStatus(value: unknown): value is VideoUpstreamStatus {
  return (
    value === 'queued' ||
    value === 'running' ||
    value === 'completed' ||
    value === 'failed' ||
    value === 'cancelled' ||
    value === 'unknown'
  )
}

const GENERIC_STATES: Record<Exclude<VideoUpstreamStatus, 'unknown'>, readonly string[]> = {
  queued: ['queued', 'pending', 'submitted', 'created', 'queueing'],
  running: ['running', 'in_progress', 'processing', 'in-progress', 'generating'],
  completed: ['completed', 'succeeded', 'success', 'succeed', 'done', 'finished'],
  failed: ['failed', 'failure', 'fail', 'error', 'rejected'],
  cancelled: ['cancelled', 'canceled', 'cancelled_by_user']
}

/** Normalizes a raw upstream status word; unknown words never become a success. */
export function normalizeVideoStatus(raw: unknown): VideoUpstreamStatus {
  if (typeof raw !== 'string') return 'unknown'
  const value = raw.trim().toLowerCase()
  if (!value) return 'unknown'
  for (const [state, words] of Object.entries(GENERIC_STATES)) {
    if (words.includes(value)) return state as VideoUpstreamStatus
  }
  return 'unknown'
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** Result URLs must be http(s) and must not embed credentials. */
export function safeResultUrl(value: unknown): string | null {
  const raw = asString(value)
  if (!raw) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.username || url.password) return null
  return url.toString()
}

function normalizeQueryOutcome(raw: unknown): VideoScriptQueryOutcome {
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  if (!record) throw new Error('The video script returned no task state')
  const rawStatus = record.status
  const status: VideoUpstreamStatus =
    rawStatus === 'pending'
      ? 'running'
      : isUpstreamStatus(rawStatus)
        ? rawStatus
        : normalizeVideoStatus(rawStatus)
  let resultUrl: string | null = null
  let resultRequiresAuth = false
  let resultHeaders: Record<string, string> | undefined
  const result = record.result
  if (typeof result === 'string') {
    resultUrl = safeResultUrl(result)
  } else if (result && typeof result === 'object') {
    const entry = result as Record<string, unknown>
    resultUrl = safeResultUrl(entry.url)
    resultRequiresAuth = entry.requiresAuth === true
    if (entry.headers && typeof entry.headers === 'object' && !Array.isArray(entry.headers)) {
      const headers: Record<string, string> = {}
      for (const [name, value] of Object.entries(entry.headers as Record<string, unknown>)) {
        if (typeof value === 'string' && /^[A-Za-z0-9-]+$/.test(name)) headers[name] = value
      }
      if (Object.keys(headers).length) resultHeaders = headers
    }
  }
  let fallbackResultUrl: string | null = null
  const fallback = record.fallback
  if (typeof fallback === 'string') fallbackResultUrl = safeResultUrl(fallback)
  else if (fallback && typeof fallback === 'object')
    fallbackResultUrl = safeResultUrl((fallback as Record<string, unknown>).url)
  return {
    status,
    progress: progressOf(record.progress),
    resultUrl,
    resultRequiresAuth,
    ...(resultHeaders ? { resultHeaders } : {}),
    fallbackResultUrl,
    error: asString(record.error),
    notFound: record.notFound === true
  }
}

export function progressOf(raw: unknown): number | null {
  const value = typeof raw === 'string' ? Number(raw.replace(/%$/, '')) : raw
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (value < 0 || value > 100) return null
  return Math.round(value)
}

/** Status payloads sometimes surface a failed state without a message. */
export function describeUpstreamState(status: VideoUpstreamStatus): string | null {
  if (status === 'failed') return 'The upstream service reported a failure'
  return null
}

/**
 * Connection test: one read-only status request for a task id the account
 * cannot own, classified by the script's `notFound` marker and the transport
 * status. A create request is never sent, so a test can never cost money.
 */
export async function runVideoProbe(
  route: VideoScriptRoute,
  probeTaskId: string,
  cancellation?: AbortSignal
): Promise<VideoProbeOutcome> {
  // A script-level validation problem (for example an incomplete custom-json
  // mapping) is a configuration error, not an unusable answer.
  const configErrors = await validateMediaScript(
    buildRequest(route, undefined, { taskId: probeTaskId, signal: cancellation })
  )
  if (configErrors.length) throw new ValidationError(configErrors.join('; '))

  let status: number | undefined
  let endpoint = ''
  const onRequest = (trace: ScriptRequestTrace): void => {
    if (trace.url) endpoint = trace.url
    if (typeof trace.status === 'number') status = trace.status
  }
  let outcome: VideoScriptQueryOutcome | null = null
  let failure: unknown = null
  try {
    outcome = await runVideoQuery(route, probeTaskId, cancellation, onRequest)
  } catch (error) {
    failure = error
  }
  if (status === undefined && failure instanceof MediaScriptHttpError) status = failure.status
  if (status === undefined && !endpoint) throw failure ?? new Error('The video script made no request')
  const httpStatus = status ?? 0
  const credentialSent = Boolean(route.apiKey && route.authHeader)
  const rejection = classifyProbe(route, httpStatus, outcome, credentialSent)
  return { rejection, httpStatus, endpoint }
}

function classifyProbe(
  route: VideoScriptRoute,
  httpStatus: number,
  outcome: VideoScriptQueryOutcome | null,
  credentialSent: boolean
): 'rejected' | 'unreadable' {
  if (!credentialSent && !route.localNoAuth) return 'unreadable'
  if (httpStatus === 401 || httpStatus === 403 || httpStatus === 404) return 'rejected'
  if (outcome?.notFound) return 'rejected'
  return 'unreadable'
}
