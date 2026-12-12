import { expect, it, vi } from 'vitest'
import { IPC_INVOKE } from '@shared/ipc/channels'
import { registerPromptStudioRequests } from './register-prompt-studio'
import type { IpcHandleRegistrar } from './trusted-ipc'

it('validates prompt studio input before calling the model', async () => {
  const handlers = new Map<string, (_event: unknown, input?: unknown) => Promise<unknown>>()
  const ipc = {
    handle: (channel: string, handler: never) => handlers.set(channel, handler)
  } as IpcHandleRegistrar
  const result = {
    prompt: 'a cat',
    translation: '一只猫',
    negative: '',
    params: '',
    note: '',
    reply: '',
    spec: { slug: 'generic', name: 'Generic', kind: 'any' },
    model: { providerKey: 'openai', modelId: 'gpt-5' }
  }
  const generate = vi.fn(async () => result)
  const adjust = vi.fn(async () => result)
  registerPromptStudioRequests(ipc, (run) => run(), { generate, adjust } as never)

  const runGenerate = (input: unknown) => handlers.get(IPC_INVOKE.promptStudioGenerate)!(null, input)
  const runAdjust = (input: unknown) => handlers.get(IPC_INVOKE.promptStudioAdjust)!(null, input)

  await expect(runGenerate({ modelSlug: 'flux', description: ' ', targetLanguage: 'zh-CN' })).rejects.toThrow(
    'Invalid prompt request'
  )
  await expect(runGenerate({ modelSlug: 'flux', description: 'x', targetLanguage: 'auto' })).rejects.toThrow(
    'Invalid prompt request'
  )
  await expect(
    runAdjust({ modelSlug: 'flux', description: 'x', targetLanguage: 'zh-CN', result: {}, instruction: 'y' })
  ).rejects.toThrow('Invalid prompt adjustment request')
  await expect(
    runGenerate({
      modelSlug: 'flux',
      description: 'x',
      targetLanguage: 'zh-CN',
      images: [{ data: 'not base64', mimeType: 'image/png' }]
    })
  ).rejects.toThrow('Invalid prompt request')
  await expect(
    runGenerate({
      modelSlug: 'flux',
      description: 'x',
      targetLanguage: 'zh-CN',
      writer: { providerKey: '', modelId: 'gpt-5' }
    })
  ).rejects.toThrow('Invalid prompt request')
  for (const maxPromptLength of [99, 8_001, 1200.5, '1200']) {
    await expect(
      runGenerate({ modelSlug: 'flux', description: 'x', targetLanguage: 'zh-CN', maxPromptLength })
    ).rejects.toThrow('Invalid prompt request')
  }
  expect(generate).not.toHaveBeenCalled()
  expect(adjust).not.toHaveBeenCalled()

  await expect(
    runGenerate({
      modelSlug: 'flux',
      description: '一只猫',
      targetLanguage: 'zh-CN',
      writer: { providerKey: 'anthropic', modelId: 'claude-sonnet-4' },
      maxPromptLength: 1200
    })
  ).resolves.toEqual(result)
  await expect(
    runGenerate({
      modelSlug: 'flux',
      description: 'x',
      targetLanguage: 'zh-CN',
      maxPromptLength: 0
    })
  ).resolves.toEqual(result)
  expect(generate).toHaveBeenLastCalledWith({
    modelSlug: 'flux',
    description: 'x',
    targetLanguage: 'zh-CN',
    maxPromptLength: 0
  })
  expect(generate).toHaveBeenCalledWith({
    modelSlug: 'flux',
    description: '一只猫',
    targetLanguage: 'zh-CN',
    writer: { providerKey: 'anthropic', modelId: 'claude-sonnet-4' },
    maxPromptLength: 1200
  })
})

it('validates and routes cached reference images of saved prompts', async () => {
  const handlers = new Map<string, (_event: unknown, input?: unknown) => Promise<unknown>>()
  const ipc = {
    handle: (channel: string, handler: never) => handlers.set(channel, handler)
  } as IpcHandleRegistrar
  const images = [{ data: 'AAAA', mimeType: 'image/png' as const }]
  const save = vi.fn(async () => undefined)
  const read = vi.fn(async () => images)
  const remove = vi.fn(async () => undefined)
  const clear = vi.fn(async () => undefined)
  registerPromptStudioRequests(
    ipc,
    (run) => run(),
    { generate: vi.fn(), adjust: vi.fn() } as never,
    { save, read, remove, clear }
  )

  const saveImages = (input: unknown) =>
    handlers.get(IPC_INVOKE.promptStudioSaveHistoryImages)!(null, input)
  const readImages = (input: unknown) =>
    handlers.get(IPC_INVOKE.promptStudioReadHistoryImages)!(null, input)
  const removeImages = (input: unknown) =>
    handlers.get(IPC_INVOKE.promptStudioRemoveHistoryImages)!(null, input)

  // The entry id is the only handle: no path, no extra fields.
  await expect(saveImages({ entryId: '../../secrets', images })).rejects.toThrow(
    'Invalid prompt history images'
  )
  await expect(
    saveImages({ entryId: crypto.randomUUID(), images: [{ data: 'AAAA', mimeType: 'image/gif' }] })
  ).rejects.toThrow('Invalid prompt history images')
  await expect(
    saveImages({ entryId: crypto.randomUUID(), images, extra: true })
  ).rejects.toThrow('Invalid prompt history images')
  await expect(readImages({ entryId: 'nope' })).rejects.toThrow('Invalid prompt history entry id')
  await expect(removeImages({ entryId: 'nope' })).rejects.toThrow('Invalid prompt history entry id')
  expect(save).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
  expect(remove).not.toHaveBeenCalled()
  expect(clear).not.toHaveBeenCalled()

  const entryId = crypto.randomUUID()
  await expect(saveImages({ entryId, images })).resolves.toBeUndefined()
  expect(save).toHaveBeenCalledWith({ entryId, images })
  await expect(readImages({ entryId })).resolves.toEqual(images)
  expect(read).toHaveBeenCalledWith(entryId)

  await removeImages({ entryId })
  expect(remove).toHaveBeenCalledWith(entryId)
  expect(clear).not.toHaveBeenCalled()
  // No entry id means the whole history: every cached set is dropped.
  await removeImages({})
  expect(clear).toHaveBeenCalledTimes(1)
})
