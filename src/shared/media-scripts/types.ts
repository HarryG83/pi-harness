/**
 * Media call scripts — the adapter layer the media menu's models speak.
 *
 * Reference: infinite-canvas `packages/model-runtime/src/call-scripts`. Each
 * upstream request shape (images API, videos API, a vendor task API, a relay's
 * own mapping) is one editable JS source that is handed the normalized inputs
 * and a small `utils` host, and returns a normalized result. The main process
 * runs the script; the renderer never executes one.
 *
 * A model's configuration names a script (`scriptId`) and may replace its
 * source (`script`); older builds stored the same choice as `protocol`, and the
 * legacy protocol ids are the builtin script ids, so existing models keep
 * working without editing `models.json`.
 */

export const MEDIA_SCRIPT_CAPABILITIES = ['image', 'video'] as const
export type MediaScriptCapability = (typeof MEDIA_SCRIPT_CAPABILITIES)[number]

export interface MediaCallScript {
  /** Stable id a model points at (`scriptId` / legacy `protocol`). */
  id: string
  name: string
  description: string
  capability: MediaScriptCapability
  /** Full editable source; `main(params)` is the entry point. */
  source: string
}

/** Generation options an image script receives (infinite-canvas shape). */
export interface ImageScriptOptions {
  size?: string
  ratio?: string
  resolution?: string
  quality?: string
  /** 1–15; absent means 1. */
  count?: number
  background?: string
  /** `data:image/png;base64,...` whose transparent pixels mark the edit area. */
  mask?: string
}

/** Generation options a video script receives (infinite-canvas shape). */
export interface VideoScriptOptions {
  seconds?: number
  size?: string
  resolution?: string
  ratio?: string
  generateAudio?: boolean
  watermark?: boolean
  seed?: number
  mode?: 'frames' | 'reference'
}

/** Model configuration a script may read (custom-json / openai-videos shapes). */
export interface VideoScriptConfig {
  customJson?: unknown
  openaiReference?: 'multipart' | 'json'
}

/** One local reference image as it was supplied, before any hosting upload. */
export interface ScriptSourceImage {
  /** `data:<mime>;base64,...` */
  dataUrl: string
  mimeType: string
  fileName: string
}

/** Per-model image configuration stored in models.json under the model's `image` key. */
export interface ImageModelMedia {
  /** Image call script this model uses; absent infers one from the model id/endpoint. */
  scriptId?: string
  /** Custom script source replacing the builtin script; kept in the model config. */
  script?: string
}

export const MAX_MEDIA_SCRIPT_BYTES = 256 * 1024
export const MAX_IMAGE_SCRIPT_COUNT = 15
