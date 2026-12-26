import { z } from 'zod'
import { MEDIA_SCRIPT_CAPABILITIES } from '../media-scripts/types'

export const MEDIA_SCRIPT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** One entry of the media call script library (builtin ids are reserved). */
export const mediaScriptSchema = z
  .object({
    id: z.string().trim().min(1).max(64).regex(MEDIA_SCRIPT_ID, 'invalid script id'),
    name: z.string().trim().min(1).max(120),
    description: z.string().max(2_000).default(''),
    capability: z.enum(MEDIA_SCRIPT_CAPABILITIES),
    source: z
      .string()
      .min(1)
      .max(256 * 1024)
      .refine((value) => value.trim().length > 0, 'script source must not be empty')
  })
  .strict()

export const mediaScriptIdSchema = z.string().trim().min(1).max(64).regex(MEDIA_SCRIPT_ID, 'invalid script id')

export const mediaScriptSaveSchema = mediaScriptSchema
export const mediaScriptRemoveSchema = z.object({ id: mediaScriptIdSchema }).strict()
