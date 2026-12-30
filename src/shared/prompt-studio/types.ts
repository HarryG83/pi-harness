/**
 * Prompt Studio — model-native prompt writing for image and video models.
 *
 * The library is a data set (not code): each entry carries the rules of one
 * model's prompt syntax. The renderer lists the entries; only main reads the
 * guidance text and puts it into the writer model's system prompt.
 */

export const PROMPT_SPEC_KINDS = ['any', 'image', 'video'] as const

/** Raster formats every chat model with vision support accepts. */
export const PROMPT_STUDIO_IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const

export type PromptStudioImageMime = (typeof PROMPT_STUDIO_IMAGE_MIME_TYPES)[number]

/** Reference images per request; keeps one prompt's token cost bounded. */
export const MAX_PROMPT_STUDIO_IMAGES = 6

/** One reference image; `data` is raw base64 with no `data:` prefix. */
export interface PromptStudioImage {
  data: string
  mimeType: PromptStudioImageMime
}

/** How many saved prompts are kept; the reference-image cache keeps the same window. */
export const MAX_PROMPT_HISTORY = 100

/**
 * A saved prompt is addressed by the UUID the renderer generated for it. It is
 * also the file-name key of its cached reference images.
 */
export const PROMPT_HISTORY_ENTRY_ID_PATTERN =
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** `any` = syntax that does not depend on the media type (generic fallback). */
export type PromptSpecKind = (typeof PROMPT_SPEC_KINDS)[number]

/**
 * What the prompt is for. The task decides the working procedure the writer
 * model follows, not the model syntax — that still comes from the spec.
 *
 * - `text-to-image` — describe a finished frame from a brief.
 * - `edit` — one editing instruction anchored on the supplied images.
 * - `from-reference` — build a new frame around the supplied images.
 * - `character-sheet` — a production character turnaround sheet: top band for
 *   face close-ups, bottom band for a headless full-body front / side / back
 *   turnaround, with the reference images as the only source of the design.
 * - `character-sheet-text` — the same sheet, but the user's own text is the
 *   only source of the design; no reference images are required.
 *
 * The default is per spec kind: `image` and `any` start at `text-to-image`,
 * `video` starts at `from-reference`. `edit` therefore needs two or more
 * reference images to be useful.
 */
export const PROMPT_STUDIO_TASKS = [
  'text-to-image',
  'edit',
  'from-reference',
  'character-sheet',
  'character-sheet-text'
] as const

export type PromptStudioTask = (typeof PROMPT_STUDIO_TASKS)[number]

/**
 * How well the entry's rules are sourced. The spec library marks every claim this
 * way, so "we could not verify this" never gets handed to the writer model as a
 * rule, and never reaches the user as one either.
 */
export const PROMPT_SPEC_VERIFICATIONS = [
  'official',
  'platform',
  'inferred',
  'community',
  'external'
] as const

export type PromptSpecVerification = (typeof PROMPT_SPEC_VERIFICATIONS)[number]

export interface PromptModelSpec {
  /** Stable identifier used by IPC; lower-case, dash separated. */
  slug: string
  /** Display name, never translated (official model name). */
  name: string
  /** Other names the user may type (compared lower-case). */
  aliases: string[]
  kind: PromptSpecKind
  /** One-line summary of the prompt style (source routing table wording). */
  style: string
  /** Source level of the guidance text. */
  verification: PromptSpecVerification
  /** Facts the source explicitly does not establish; never state them as rules. */
  unverified: string[]
  /**
   * Aspect ratios the source records as accepted, upper-case `W:H`. Empty means
   * the source does not enumerate them, and the writer only asks for a ratio
   * when the user gave one.
   */
  aspectRatios?: string[]
  /** Model-native rules handed to the writer model verbatim. */
  guidance: string
}

/** Everything one generated prompt can carry. Empty strings mean "not applicable". */
export interface PromptStudioDraft {
  prompt: string
  translation: string
  negative: string
  /** One-line JSON object of the request parameters the model supports, or "". */
  params: string
  note: string
  reply: string
}

export interface PromptStudioResult extends PromptStudioDraft {
  spec: { slug: string; name: string; kind: PromptSpecKind }
  /** The chat model that wrote the prompt, shown as result metadata. */
  model: { providerKey: string; modelId: string }
}

export interface PromptStudioMessage {
  role: 'user' | 'assistant'
  text: string
}

/** The chat model that writes the prompt (the target spec is a separate choice). */
export interface PromptStudioWriterModel {
  providerKey: string
  modelId: string
}

export interface PromptStudioGenerateInput {
  /** Model spec slug or one of its aliases. */
  modelSlug: string
  description: string
  targetLanguage: string
  /** Reference images shown to the writer model. */
  images?: PromptStudioImage[]
  /** Chat model that writes the prompt; omitted means the active chat model. */
  writer?: PromptStudioWriterModel
  /** Prompt character ceiling for this target model; 0 means no limit, omitted means 2500. */
  maxPromptLength?: number
  /** Working procedure for the writer model; omitted derives it from the spec kind. */
  task?: PromptStudioTask
}

export interface PromptStudioAdjustInput extends PromptStudioGenerateInput {
  result: PromptStudioDraft
  instruction: string
  history?: PromptStudioMessage[]
}
