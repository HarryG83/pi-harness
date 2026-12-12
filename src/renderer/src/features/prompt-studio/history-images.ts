/**
 * Reference images of saved Prompt Studio prompts.
 *
 * The saved prompts are a small IndexedDB list; their image bytes are files
 * under the app's user-data directory (Main owns them). Opening a saved prompt
 * reads them back here, so the composer shows the same references the prompt
 * was written from even after a restart.
 */

import type { PromptStudioImage } from '@shared/prompt-studio/types'
import { callApi, getApi } from '@renderer/composables/useApi'
import { readLegacyPromptHistoryImages } from './history'

/** Replaces the cached set of one saved prompt; an empty list clears it. */
export function savePromptHistoryImages(
  entryId: string,
  images: PromptStudioImage[]
): Promise<void> {
  return callApi(() => getApi().promptStudio.saveHistoryImages({ entryId, images }))
}

/**
 * Reads a saved prompt's reference images. Prompts saved before the images moved
 * out of IndexedDB are migrated on first open.
 */
export async function readPromptHistoryImages(entryId: string): Promise<PromptStudioImage[]> {
  const cached = await callApi(() =>
    getApi().promptStudio.readHistoryImages({ entryId })
  ).catch(() => [] as PromptStudioImage[])
  if (cached.length) return cached
  const legacy = await readLegacyPromptHistoryImages(entryId).catch(() => [])
  if (legacy.length) {
    await savePromptHistoryImages(entryId, legacy).catch(() => undefined)
  }
  return legacy
}

export function removePromptHistoryImages(entryId: string): Promise<void> {
  return callApi(() => getApi().promptStudio.removeHistoryImages({ entryId }))
}

/** Drops every cached set, used when the whole history is cleared. */
export function clearPromptHistoryImages(): Promise<void> {
  return callApi(() => getApi().promptStudio.removeHistoryImages({}))
}
