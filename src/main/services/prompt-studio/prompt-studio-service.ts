/**
 * Prompt Studio — turns a plain description into one model-native prompt.
 *
 * The rules of the target model live in the shared spec library; this service
 * only selects the spec, assembles the system prompt, calls the active chat
 * model once and validates the JSON the model returns. No files are written and
 * no request is retried beyond the SDK's own retry.
 */

import { homedir } from 'node:os'
import { loadPiCodingAgent } from '../../agent/pi-sdk'
import { loadManagedProviderKeys } from '../../pi/managed-provider-keys'
import { AgentError, ValidationError } from '../errors'
import { log } from '../logger'
import {
  uploadReferenceImages,
  type ReferenceImageUploader
} from '../../agent-settings/reference-image-upload'
import { inspectRuntimeError } from '@shared/workspace/runtime-error'
import { APP_LANGUAGE_LABELS, type AppLocale } from '@shared/constants/language'
import { resolveModelInput } from '@shared/constants/provider-presets'
import { getSupportedThinkingLevels } from '@shared/thinking/levels'
import { resolvePromptSpec, PROMPT_SPEC_VERIFICATION_LABELS } from '@shared/prompt-studio/specs'
import { buildProcedure, resolvePromptTask } from '@shared/prompt-studio/procedures'
import {
  DEFAULT_PROMPT_STUDIO_PROMPT_LIMIT,
  resolvePromptStudioPromptLimit
} from '@shared/prompt-studio/limits'
import type {
  PromptModelSpec,
  PromptStudioAdjustInput,
  PromptStudioDraft,
  PromptStudioGenerateInput,
  PromptStudioImage,
  PromptStudioResult,
  PromptStudioTask,
  PromptStudioWriterModel
} from '@shared/prompt-studio/types'
import type { PiConfigService } from '../../pi/config-service'

const GENERATION_TIMEOUT_MS = 120_000
const MAX_HISTORY = 12
const MAX_FIELD = 8_000
/** Raw model answer kept in the diagnostic log when the output is rejected. */
const RAW_LOG_LIMIT = 2_000

/**
 * Output budget. A full prompt (about 400-500 words) plus its complete
 * translation and the note needs far more than the two thousand tokens a short
 * answer used to fit; reasoning shares this budget on many endpoints.
 */
export const PROMPT_MAX_TOKENS = { reasoning: 6_000, plain: 4_000 } as const

export interface PromptCompletionRequest {
  system: string
  user: string
  images: PromptStudioImage[]
  /** Hosted URLs aligned with `images` when image hosting is enabled. */
  imageUrls?: string[]
  /** Writer chosen in the UI; omitted means the active chat model. */
  model?: PromptStudioWriterModel
}

export interface PromptCompletion {
  text: string
  providerKey: string
  modelId: string
}

/** Injectable so tests never touch the Pi SDK or a provider. */
export type PromptCompleter = (request: PromptCompletionRequest) => Promise<PromptCompletion>

export class PromptStudioService {
  private readonly complete: PromptCompleter

  constructor(
    config: Pick<PiConfigService, 'getActiveModel' | 'modelsPath'>,
    complete?: PromptCompleter,
    private readonly imageHost?: ReferenceImageUploader
  ) {
    this.complete = complete ?? createModelCompleter(config, imageHost)
  }

  /** Hosted URLs of the attached references, or undefined when hosting is off. */
  private async imageUrls(images: PromptStudioImage[]): Promise<string[] | undefined> {
    if (!images.length) return undefined
    const urls = await uploadReferenceImages(
      this.imageHost,
      images.map((image, index) => ({
        base64: image.data,
        mimeType: image.mimeType,
        name: `reference-${index + 1}`
      }))
    )
    return urls ?? undefined
  }

  /** First pass: description -> one complete prompt. */
  async generate(input: PromptStudioGenerateInput): Promise<PromptStudioResult> {
    const spec = resolvePromptSpec(input.modelSlug)
    const target = targetLanguage(input.targetLanguage)
    const images = input.images ?? []
    const imageUrls = await this.imageUrls(images)
    const promptLimit = resolvePromptStudioPromptLimit(input.maxPromptLength)
    const limitNote = promptLimit === null ? '' : `，prompt 不能超过 ${promptLimit} 个字符`
    const completion = await this.complete({
      system: buildPromptSystem(spec, target, images.length, input.maxPromptLength, input.task),
      user: `【需求】\n${input.description.trim()}\n\n${referenceNote(images.length)}按上面的规范把画面写完整（不要压缩成摘要）${limitNote}，只输出 JSON。`,
      images,
      ...(imageUrls ? { imageUrls } : {}),
      ...(input.writer ? { model: input.writer } : {})
    })
    return this.toResult(spec, completion, parsePromptOutput(completion.text))
  }

  /** Follow-up: keep the current result and apply one change instruction. */
  async adjust(input: PromptStudioAdjustInput): Promise<PromptStudioResult> {
    const spec = resolvePromptSpec(input.modelSlug)
    const target = targetLanguage(input.targetLanguage)
    const images = input.images ?? []
    const imageUrls = await this.imageUrls(images)
    const promptLimit = resolvePromptStudioPromptLimit(input.maxPromptLength)
    const limitNote = promptLimit === null ? '' : `\n\nprompt 不能超过 ${promptLimit} 个字符。`
    const completion = await this.complete({
      system: `${buildPromptSystem(spec, target, images.length, input.maxPromptLength, input.task)}${ADJUST_RULES}`,
      user: `${buildAdjustUser(input)}${limitNote}`,
      images,
      ...(imageUrls ? { imageUrls } : {}),
      ...(input.writer ? { model: input.writer } : {})
    })
    return this.toResult(spec, completion, parsePromptOutput(completion.text))
  }

  private toResult(
    spec: PromptModelSpec,
    completion: PromptCompletion,
    draft: PromptStudioDraft
  ): PromptStudioResult {
    return {
      ...draft,
      spec: { slug: spec.slug, name: spec.name, kind: spec.kind },
      model: { providerKey: completion.providerKey, modelId: completion.modelId }
    }
  }
}

export function buildPromptSystem(
  spec: PromptModelSpec,
  languageLabel: string,
  imageCount = 0,
  maxPromptLength = DEFAULT_PROMPT_STUDIO_PROMPT_LIMIT,
  requestedTask?: PromptStudioTask
): string {
  const promptLimit = resolvePromptStudioPromptLimit(maxPromptLength)
  const task = resolvePromptTask(spec.kind, requestedTask, imageCount > 0)
  return [
    '你是一名提示词工程师。用户会给你一段中文或英文的画面描述，你要按目标模型的原生语法写出一条可以直接粘贴使用的提示词。',
    '',
    '硬规则：',
    '- 提示词正文使用英文；只有「画内要渲染的文字」保留原文并用双引号包住。如果规范明确说明该模型的中文更准，且画面依赖中文内容，可以用中文写主体描述。',
    '- 严格按下面的模型规范写：标签型只写该风格真实存在的词；自然语言型写完整句子；视频模型按它的分层公式写。质量词、负面词、参数只在该规范明确支持时才给，不要编造。',
    '- 规范里「未确认」的部分一律不要写成事实，也不要当成规则用；用户问到就照实说不确定。',
    '- 标签型模型（anima、moss 等）：角色、作品、系列名用规范给的写法，系列名带括号时按规范转义；自然语言型模型不要因此改成 tag 语法。',
    '- 只写看得见的画面结果，不写相机型号、软件名、渲染器，除非用户点名。',
    '- 安全红线：不写未成年角色的性化内容。',
    '',
    '扩写要求（默认是补全，不是缩写）：',
    '- 用户只给一两句话时，画面里缺的部分由你按规范定下来：背景、光线、构图、材质、配色都要落到具体。留白等于把控制权交回去。',
    ...(promptLimit === null
      ? [
          '- 目标密度：按规范允许的密度把画面写完整——图片提示词通常是一段约 20 句的完整描述，不要只给摘要或要点；视频按该模型的分层公式把每一层写满。用户没提到的东西按规范补全，不要只补最小值。'
        ]
      : [
          `- 提示词正文硬上限：${promptLimit} 个字符（只算 prompt，含空格和标点；translation、params、note 不计入）。这是硬性约束，超过上限的结果不可用：输出前自己数一遍 prompt 的字符数，写到接近上限就停，绝不能超；估算会超就优先删空泛形容词，保留具体信息。`,
          '- 目标密度：在上面的字符上限内写到接近上限——图片提示词通常是一段约 20 句的完整描述，不要为了凑字数越过上限；视频按该模型的分层公式把每一层写满。用户没提到的东西按规范补全，不要只补最小值。'
        ]),
    '- 只有规范给了硬上限（如 wan 800 字符、kolors 256 token、hailuo 2000 字符、recraft 1000 字符、ideogram 3.0 约 150 词）时才压缩，并且优先删空泛形容词，保留具体信息。',
    '- 枚举，不要概括：不写「若干装饰」「各种元素」，写清每样东西是什么、有几个。',
    '- 抽象形容词换具体名词：「漂亮」-> 白色蕾丝、柔和侧光的浅景深；「8K 超清」-> 光线方向、材质、景深。',
    '- 材质和表面要写：拉丝金属、哑光塑料、釉面陶瓷、粗亚麻、做旧木头、磨砂玻璃、水痕、笔触。',
    '- 颜色带修饰词：藏青、灰蓝、米白、暖赭，不要只写「蓝色」。',
    '- 一个主体一句话；多个人物点名写「Two girls: A ..., B ...」，不用 she/he 指代。',
    '- 人物写看得见的表面：体型、姿态、视线、表情、发型、肤色，以及每件衣物的颜色和材质；年龄写人生阶段或年代，不写具体岁数。',
    '- 物体按类别写，不写品牌，除非用户点名。',
    '- 画面内部要自洽：阴影背离光源、反射对得上、相邻物体的比例一致。',
    '- 生成类模型用观察者语气描述完成的画面（现在时、第三人称，不写 you / 请 / 让 AI）；只有规范明确要写编辑指令的模型（Kontext、Qwen-Image-Edit、Nano Banana 多轮）才写成指令。',
    '- 补充了什么要在 note 里用一句中文说清，不要把补充内容藏起来。',
    '',
    '输出：只输出一个 JSON 对象，不要代码块、不要前言后语、不要提纲或摘要。字段固定这五个，每次都要出现；字符串字段没有内容就写空串，params 没有内容就写空对象 {}：',
    '{"prompt":"提示词正文","translation":"译文","negative":"负面词或空串","params":{"aspect_ratio":"16:9","duration":5},"note":"一句补充说明或空串"}',
    'prompt 必须是成品全文：不能只给要点、不能用「…」占位、不能因为长就截断。',
    `translation 是 prompt 的${languageLabel}完整直译，长度与 prompt 相当，不是摘要；标签串也要逐项译出，方便对照。`,
    'negative 只在该模型支持负面词时填写，不支持就留空串。params 必须是 JSON 对象，不能是字符串；键用规范里的参数名，把规范明确支持的项全写上；一个支持的参数都没有就写 {}。',
    '',
    `### 目标模型：${spec.name}`,
    `### 提示词风格：${spec.style}`,
    `### 规范来源：${PROMPT_SPEC_VERIFICATION_LABELS[spec.verification]}`,
    `### 模型规范\n${spec.guidance}`,
    ...(spec.unverified.length
      ? ['### 规范未确认的部分（不要当成规则）', ...spec.unverified.map((item) => `- ${item}`)]
      : []),
    '',
    buildProcedure({
      task,
      imageCount,
      supportedRatios: spec.aspectRatios ?? []
    }),
    ...(imageCount > 0 ? ['', REFERENCE_IMAGE_RULES] : [])
  ].join('\n')
}

/**
 * Reference images are input, not something to edit: the prompt still has to
 * describe the finished result, so the model is told not to write edit commands.
 * The edit procedure above overrides this by giving each image a role.
 */
const REFERENCE_IMAGE_RULES = [
  '### 参考图',
  '用户这次附了参考图（见本条消息里的图片，按顺序称为图1、图2……）。按参考图里的主体外观、风格和构图来写提示词；参考图与文字要求冲突时以文字要求为准。',
  '用户要求基于参考图时（例如按图1反推人物三视图），必须先把参考图里真实看得见的每项特征写进提示词：发型发色、脸部特征、肤色、体型、每件服装的颜色材质款式和配饰，并说明各视图与原图一致，不得另换人物或服装。',
  '真的看不到图时才可以说明无法读取参考图；能看到图却写「未能读取参考图」，或因此自行补定人物外观和服装，都是错误输出。确实看不清的局部，就在 note 里说明是哪一处。',
  '输出的是提示词本身，不要写成「把参考图改成…」这类编辑指令。'
].join('\n')

function referenceNote(imageCount: number): string {
  if (imageCount <= 0) return ''
  return `【参考图】本次共附 ${imageCount} 张参考图，按本条消息里的顺序依次是图1${imageCount > 1 ? `、图2…图${imageCount}` : ''}，描述里提到的「图N」就是这些图片。这些图片就在本条消息里，必须按图上真实可见的内容来写；不要在输出里说看不到、读不到或无法显示参考图。只有拿不准的局部，才在 note 里说明。\n`
}

const ADJUST_RULES = [
  '',
  '### 本轮是修改，不是重写',
  '- 输出更新后的完整结果（字段与上面一模一样的 JSON），不要只给差异；没被要求改的部分原样保留。',
  '- 保留原有细节的密度：不要为了省字数删掉没被点名的描写，修改后长度应与原来相当或更长。',
  '- 但提示词正文仍须遵守上面的字符上限；两者冲突时先满足上限。',
  '- 沿用上一轮的工序和画幅决策：这一轮只是在此基础上改动，不要换一套写法重来。',
  '- 额外增加一个字段 reply，用一句中文说清这次改了什么；如果用户只是在提问，就在 reply 里直接回答。',
  '- 只在被点名的地方改动，其余部分不要顺手重写。'
].join('\n')

function targetLanguage(locale: string): string {
  return APP_LANGUAGE_LABELS[locale as AppLocale] ?? '简体中文'
}

export function buildAdjustUser(input: PromptStudioAdjustInput): string {
  const history = (input.history ?? []).slice(-MAX_HISTORY)
  const lines = ['【原始需求】', input.description.trim() || '（未提供）', '', '【当前结果】', JSON.stringify(input.result, null, 2), '']
  if (history.length) {
    lines.push('【此前的修改对话】')
    for (const turn of history) {
      lines.push(`${turn.role === 'assistant' ? '助手' : '用户'}：${clip(turn.text, 2_000)}`)
    }
    lines.push('')
  }
  lines.push('【本轮要求】', input.instruction.trim(), '', '只输出 JSON。')
  return lines.join('\n')
}

/** Pull the JSON object out of a reply that may be fenced or padded with prose. */
export function parsePromptOutput(text: string): PromptStudioDraft {
  const unusable = (reason: string): never => {
    log.prompt.warn('prompt output rejected', {
      reason,
      length: String(text ?? '').length,
      raw: clip(String(text ?? ''), RAW_LOG_LIMIT)
    })
    throw new AgentError('The model did not return a usable prompt.')
  }
  let source = String(text ?? '').trim()
  const fenced = source.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]) source = fenced[1].trim()
  const start = source.indexOf('{')
  const end = source.lastIndexOf('}')
  if (start < 0 || end <= start) unusable('no JSON object in answer')
  const candidate = source.slice(start, end + 1)
  let parsed: unknown
  try {
    parsed = parseCandidate(candidate)
  } catch {
    unusable('JSON parse failed')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    unusable('answer is not a JSON object')
  }
  const record = parsed as Record<string, unknown>
  const pick = (key: string): string =>
    typeof record[key] === 'string' ? clip((record[key] as string).trim(), MAX_FIELD) : ''
  const prompt = pick('prompt')
  if (!prompt) unusable('prompt field is missing or empty')
  return {
    prompt,
    translation: pick('translation'),
    negative: readList(record.negative),
    params: readParams(record.params),
    note: pick('note'),
    reply: pick('reply')
  }
}

/** JSON.parse with the small repairs a hand-written reply needs. */
function parseCandidate(candidate: string): unknown {
  const normalized = (text: string): string =>
    text.replace(/\r?\n/g, ' ').replace(/,\s*}/g, '}').replace(/,\s*]/g, ']')
  const variants = [
    candidate,
    repairWrappedParams(candidate),
    normalized(candidate),
    normalized(repairWrappedParams(candidate))
  ]
  for (const variant of variants) {
    try {
      return JSON.parse(variant)
    } catch {
      /* try the next shape */
    }
  }
  throw new AgentError('The model did not return a usable prompt.')
}

/**
 * Models sometimes wrap the parameter object in a string without escaping the
 * inner quotes — `"params":"{"aspect_ratio":"16:9"}"` — which is not valid JSON.
 * Turn that one field back into a real object so the rest of the reply parses.
 */
function repairWrappedParams(source: string): string {
  const match = /"params"\s*:\s*"/.exec(source)
  if (!match) return source
  const open = match.index + match[0].length
  if (source[open] !== '{') return source
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = open; index < source.length; index += 1) {
    const char = source[index]
    if (escaped) {
      escaped = false
      continue
    }
    if (char === '\\') {
      escaped = true
      continue
    }
    if (char === '"') {
      inString = !inString
      continue
    }
    if (inString) continue
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        if (source[index + 1] !== '"') return source
        const before = source.slice(0, match.index)
        const after = source.slice(index + 2)
        return `${before}"params":${source.slice(open, index + 1)}${after}`
      }
    }
  }
  return source
}

/**
 * `params` is asked for as a JSON object, but a model may answer with a string
 * or with a plain line. All three are kept, and an object is flattened back to
 * one line so nothing the model decided is dropped.
 */
function readParams(value: unknown): string {
  if (typeof value === 'string') return clip(value.trim(), MAX_FIELD)
  if (value && typeof value === 'object') return clip(JSON.stringify(value), MAX_FIELD)
  return ''
}

/** A negative prompt may arrive as a list; join it back into one line. */
function readList(value: unknown): string {
  if (typeof value === 'string') return clip(value.trim(), MAX_FIELD)
  if (Array.isArray(value)) {
    return clip(
      value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean)
        .join(', '),
      MAX_FIELD
    )
  }
  return ''
}

function clip(value: string, limit: number): string {
  return value.length > limit ? value.slice(0, limit) : value
}

/**
 * Reference images need a model whose interface accepts image parts. The
 * effective modalities come from the provider catalog first, then the model's
 * own configuration, so a model the user marked as text-only is refused here.
 */
export function assertImageInput(
  model: {
    providerKey: string
    modelId: string
    configuredInput?: readonly ('text' | 'image')[]
  },
  imageCount: number
): void {
  if (imageCount === 0) return
  const input = resolveModelInput(model)
  if (input.includes('image')) return
  throw new ValidationError(
    `The active model (${model.providerKey}/${model.modelId}) cannot read images. Switch to a vision-capable model or remove the reference images.`
  )
}

/** One-off completion on the active model, using the same plumbing as git commit messages. */
export function createModelCompleter(
  config: Pick<PiConfigService, 'getActiveModel' | 'modelsPath'>,
  imageHost?: ReferenceImageUploader
): PromptCompleter {
  return async ({ system, user, images, imageUrls, model: writer }) => {
    const { providerKey, modelId } = writer ?? (await config.getActiveModel())
    if (!providerKey || !modelId) {
      throw new ValidationError('Select an active model before writing a prompt.')
    }
    const sdk = await loadPiCodingAgent()
    if (!sdk.createAgentSessionServices) {
      throw new AgentError('Pi SDK model services are unavailable.')
    }
    const agentDir = sdk.getAgentDir?.() ?? ''
    const services = await sdk.createAgentSessionServices({
      cwd: agentDir || homedir(),
      agentDir
    })
    await loadManagedProviderKeys(services.modelRuntime, agentDir)
    let model = services.modelRuntime.getModel(providerKey, modelId)
    if (!model) {
      await services.modelRuntime.refresh({ allowNetwork: false })
      model = services.modelRuntime.getModel(providerKey, modelId)
    }
    if (!model) throw new AgentError(`Model not found: ${providerKey}/${modelId}`)

    // The writer model is the interface that has to read the reference images;
    // refuse early instead of failing at the provider with a raw payload error.
    assertImageInput({ providerKey, modelId, configuredInput: model.input }, images.length)
    // The catalog may know the model accepts images while models.json still
    // says text-only. Pi drops image blocks from any model whose input omits
    // "image", so the request must carry the resolved modalities.
    const requestModel =
      images.length > 0 && !(model.input ?? []).includes('image')
        ? {
            ...model,
            input: [...resolveModelInput({ providerKey, modelId, configuredInput: model.input })]
          }
        : model

    // Direct callers of the completer still get hosted references when they
    // pass an image host; PromptStudioService already uploaded them upstream.
    const hostedUrls =
      imageUrls ??
      (images.length
        ? ((await uploadReferenceImages(
            imageHost,
            images.map((image, index) => ({
              base64: image.data,
              mimeType: image.mimeType,
              name: `reference-${index + 1}`
            }))
          )) ?? undefined)
        : undefined)
    const hostedByDataUrl = new Map<string, string>()
    if (hostedUrls && hostedUrls.length === images.length) {
      images.forEach((image, index) => {
        const url = hostedUrls[index]
        if (url) hostedByDataUrl.set(`data:${image.mimeType};base64,${image.data}`, url)
      })
    }

    // The shared Main log carries one line per request, so "did the pictures
    // actually go out?" is answerable from logs alone. Only sizes and flags are
    // logged — never the image bytes or the prompt text.
    const startedAt = Date.now()
    log.prompt.info('prompt: request started', {
      providerKey,
      modelId,
      withImages: images.length > 0,
      imageCount: images.length,
      imageBytes: images.reduce((total, image) => total + base64Bytes(image.data), 0),
      hostedImages: hostedUrls?.length ?? 0,
      modelInput: requestModel.input
    })

    const levels = model.reasoning ? getSupportedThinkingLevels(model.thinkingLevelMap) : []
    const reasoning = levels.includes('low') ? 'low' : levels.find((level) => level !== 'off')
    const response = await services.modelRuntime.completeSimple(
      requestModel,
      {
        systemPrompt: system,
        messages: [
          {
            role: 'user',
            content:
              images.length > 0
                ? [
                    { type: 'text' as const, text: user },
                    ...images.map((image) => ({
                      type: 'image' as const,
                      data: image.data,
                      mimeType: image.mimeType
                    }))
                  ]
                : user,
            timestamp: Date.now()
          }
        ]
      },
      {
        timeoutMs: GENERATION_TIMEOUT_MS,
        maxRetries: 1,
        maxTokens: reasoning ? PROMPT_MAX_TOKENS.reasoning : PROMPT_MAX_TOKENS.plain,
        temperature: 0.7,
        reasoning,
        ...(reasoning === 'low' ? { thinkingBudgets: { low: 256 } } : {}),
        ...(hostedByDataUrl.size
          ? {
              onPayload: (payload: unknown) =>
                replaceImageDataUrls(payload, hostedByDataUrl)
            }
          : {})
      }
    )
    if (response.errorMessage) {
      log.prompt.warn('prompt: request failed', {
        providerKey,
        modelId,
        withImages: images.length > 0,
        durationMs: Date.now() - startedAt,
        error: inspectRuntimeError(response.errorMessage).userMessage
      })
      throw new AgentError(inspectRuntimeError(response.errorMessage).userMessage)
    }
    // A cut-off answer cannot hold the whole prompt: report it instead of
    // handing back something that parses as a shorter one.
    if (response.stopReason === 'length') {
      throw new AgentError(
        'The model ran out of output tokens before it finished the prompt. Retry, or switch to a model with a larger output limit.'
      )
    }
    const text = response.content
      .flatMap((part) => (part.type === 'text' && typeof part.text === 'string' ? [part.text] : []))
      .join('')
      .trim()
    if (!text) throw new AgentError('The model returned an empty answer. Try again or switch models.')
    log.prompt.info('prompt: request finished', {
      providerKey,
      modelId,
      withImages: images.length > 0,
      durationMs: Date.now() - startedAt,
      textChars: text.length,
      stopReason: response.stopReason
    })
    return { text, providerKey, modelId }
  }
}

/** Replace image data URLs in an outgoing model payload with hosted URLs. */
export function replaceImageDataUrls(
  payload: unknown,
  hostedByDataUrl: ReadonlyMap<string, string>
): unknown {
  if (typeof payload === 'string') return hostedByDataUrl.get(payload) ?? payload
  if (Array.isArray(payload)) {
    return payload.map((entry) => replaceImageDataUrls(entry, hostedByDataUrl))
  }
  if (!payload || typeof payload !== 'object') return payload
  const next: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    next[key] = replaceImageDataUrls(value, hostedByDataUrl)
  }
  return next
}

/** Decoded byte size of a base64 payload, without decoding it. */
function base64Bytes(data: string): number {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  return Math.floor((data.length * 3) / 4) - padding
}
