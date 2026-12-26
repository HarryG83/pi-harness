import type { ModelForm } from '@shared/schemas/domain'
import type { VideoModelMedia, VideoProtocolId } from '@shared/video/types'

type MediaForm = NonNullable<ModelForm['media']>

/**
 * Plain snapshot of the model form media block. The form is reactive, so its
 * nested `video` capability is a Proxy — Electron's structured clone rejects
 * those with "An object could not be cloned". Copy every field explicitly so
 * the payload crossing the preload boundary only holds plain values.
 */
export function toIpcModelMedia(
  media: MediaForm,
  routing: {
    /** Legacy protocol selector; kept so an older build still reads a routing. */
    protocol: VideoProtocolId | null
    /** Media call script of a video model; `null` leaves the script inferred. */
    scriptId?: string | null
    /** Custom video script source; `null` uses the builtin script of the id. */
    script?: string | null
    /** Image call script of an image model; `null` leaves it inferred. */
    imageScriptId?: string | null
    /** Custom image script source; `null` uses the builtin script of the id. */
    imageScript?: string | null
    customJson: VideoModelMedia['customJson'] | null
    generationDefaults: VideoModelMedia['generationDefaults'] | null
    overrides: VideoModelMedia['overrides'] | null
    /** Paid image/video request timeout in ms; `null` uses the default. */
    timeoutMs: number | null
    /** Video prompt ceiling; `null` uses the default limit. */
    maxPromptLength: number | null
    /** How `openai-videos` carries the reference image; `null` means the adapter default `json`. */
    openaiReference: VideoModelMedia['openaiReference'] | null
    /** Accepted parameter values this model declares; `null` clears them. */
    constraints: VideoModelMedia['constraints'] | null
  }
): MediaForm {
  return {
    image: media.image,
    video: media.video
      ? { t2v: media.video.t2v === true, i2v: media.video.i2v === true }
      : null,
    protocol: routing.protocol,
    scriptId: routing.scriptId ?? null,
    script: routing.script ?? null,
    imageScriptId: routing.imageScriptId ?? null,
    imageScript: routing.imageScript ?? null,
    timeoutMs: routing.timeoutMs,
    maxPromptLength: routing.maxPromptLength,
    generationDefaults: routing.generationDefaults ?? null,
    overrides: routing.overrides ?? null,
    customJson: routing.customJson,
    openaiReference: routing.openaiReference ?? null,
    constraints: routing.constraints ?? null
  }
}
