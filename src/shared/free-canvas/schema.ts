import { z } from 'zod'

export const freeCanvasBoundsSchema = z
  .object({
    x: z.number().int().min(0).max(10000),
    y: z.number().int().min(0).max(10000),
    width: z.number().int().min(0).max(10000),
    height: z.number().int().min(0).max(10000)
  })
  .strict()

export const freeCanvasShowSchema = z.object({ bounds: freeCanvasBoundsSchema }).strict()

export const freeCanvasFailureReasonSchema = z.enum([
  'WORKSPACE_LOCKED',
  'EADDRINUSE',
  'INVALID_PORT',
  'START_FAILED'
])

export const freeCanvasFailureSchema = z.object({ reason: freeCanvasFailureReasonSchema }).strict()

export type FreeCanvasBounds = z.infer<typeof freeCanvasBoundsSchema>
export type FreeCanvasShowInput = z.infer<typeof freeCanvasShowSchema>
export type FreeCanvasFailureReason = z.infer<typeof freeCanvasFailureReasonSchema>
export type FreeCanvasFailure = z.infer<typeof freeCanvasFailureSchema>

export interface FreeCanvasShowResult {
  url: string
}

/** The workbench's channel tree, filled from Pi-Harness providers. */
export type FreeCanvasGroupModel = {
  name: string
  capability: 'image' | 'video' | 'text' | 'audio'
}

export type FreeCanvasGroup = {
  id: string
  name: string
  /** Placeholder so the workbench accepts the group; real credentials stay in Main. */
  apiKey: string
  hasApiKey: boolean
  models: FreeCanvasGroupModel[]
}

export type FreeCanvasChannel = {
  id: string
  name: string
  baseUrl: string
  groups: FreeCanvasGroup[]
}
