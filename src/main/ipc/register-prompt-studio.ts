import { IPC_INVOKE } from '@shared/ipc/channels'
import {
  promptHistoryImagesEntrySchema,
  promptHistoryImagesRemoveSchema,
  promptHistoryImagesSaveSchema,
  promptStudioAdjustSchema,
  promptStudioGenerateSchema
} from '@shared/schemas/prompt'
import { ValidationError } from '../services/errors'
import type { PromptStudioService } from '../services/prompt-studio/prompt-studio-service'
import type { PromptHistoryImageCache } from '../services/prompt-studio/prompt-history-images'
import type { IpcHandleRegistrar } from './trusted-ipc'

/**
 * Prompt Studio IPC. Inputs are validated before they reach the model, so no
 * free-form object (and no credential) can travel to the provider unwrapped.
 *
 * Reference images of saved prompts are cached as files under user data, never
 * inside the saved list: the renderer only ever addresses them by entry id.
 */
export function registerPromptStudioRequests(
  ipc: IpcHandleRegistrar,
  wrap: <T>(run: () => Promise<T>) => Promise<unknown>,
  promptStudio: Pick<PromptStudioService, 'generate' | 'adjust'>,
  historyImages?: Pick<PromptHistoryImageCache, 'save' | 'read' | 'remove' | 'clear'>
) {
  ipc.handle(IPC_INVOKE.promptStudioGenerate, (_event, input: unknown) =>
    wrap(async () => {
      const parsed = promptStudioGenerateSchema.safeParse(input)
      if (!parsed.success) {
        throw new ValidationError('Invalid prompt request', { issues: parsed.error.issues })
      }
      return promptStudio.generate(parsed.data)
    })
  )

  ipc.handle(IPC_INVOKE.promptStudioAdjust, (_event, input: unknown) =>
    wrap(async () => {
      const parsed = promptStudioAdjustSchema.safeParse(input)
      if (!parsed.success) {
        throw new ValidationError('Invalid prompt adjustment request', {
          issues: parsed.error.issues
        })
      }
      return promptStudio.adjust(parsed.data)
    })
  )

  ipc.handle(IPC_INVOKE.promptStudioSaveHistoryImages, (_event, input: unknown) =>
    wrap(async () => {
      const parsed = promptHistoryImagesSaveSchema.safeParse(input)
      if (!parsed.success) throw new ValidationError('Invalid prompt history images')
      if (!historyImages) throw new ValidationError('Prompt history image cache is unavailable')
      await historyImages.save(parsed.data)
    })
  )

  ipc.handle(IPC_INVOKE.promptStudioReadHistoryImages, (_event, input: unknown) =>
    wrap(async () => {
      const parsed = promptHistoryImagesEntrySchema.safeParse(input)
      if (!parsed.success) throw new ValidationError('Invalid prompt history entry id')
      if (!historyImages) return []
      return historyImages.read(parsed.data.entryId)
    })
  )

  ipc.handle(IPC_INVOKE.promptStudioRemoveHistoryImages, (_event, input: unknown) =>
    wrap(async () => {
      const parsed = promptHistoryImagesRemoveSchema.safeParse(input)
      if (!parsed.success) throw new ValidationError('Invalid prompt history entry id')
      if (!historyImages) return
      if (parsed.data.entryId) await historyImages.remove(parsed.data.entryId)
      else await historyImages.clear()
    })
  )
}
