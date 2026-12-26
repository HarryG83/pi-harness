import { expect, it, vi } from 'vitest'
import { IPC_INVOKE } from '@shared/ipc/channels'
import { registerMediaScriptRequests } from './register-media-scripts'
import type { ProviderService } from '../services/provider-service'
import type { IpcHandleRegistrar } from './trusted-ipc'

it('forwards the media script library calls and surfaces main validation errors', async () => {
  const handlers = new Map<string, (_event: unknown, input?: unknown) => Promise<unknown>>()
  const ipc = {
    handle: (channel: string, handler: never) => handlers.set(channel, handler)
  } as IpcHandleRegistrar
  const directory = { scripts: [], removedBuiltinIds: [], customIds: [] }
  const listMediaScripts = vi.fn(async () => directory)
  const saveMediaScript = vi.fn(async (raw: unknown) => {
    if (!raw || typeof raw !== 'object') throw new Error('Invalid media script')
    return directory
  })
  const removeMediaScript = vi.fn(async () => directory)
  const restoreMediaScript = vi.fn(async () => directory)
  registerMediaScriptRequests(ipc, (run) => run(), {
    listMediaScripts,
    saveMediaScript,
    removeMediaScript,
    restoreMediaScript
  } as unknown as Pick<
    ProviderService,
    'listMediaScripts' | 'saveMediaScript' | 'removeMediaScript' | 'restoreMediaScript'
  >)

  const call = (channel: string, input?: unknown) => handlers.get(channel)!(null, input)

  await expect(call(IPC_INVOKE.mediaScriptList)).resolves.toEqual(directory)
  await expect(call(IPC_INVOKE.mediaScriptSave, { id: 'x' })).resolves.toEqual(directory)
  // A malformed payload is rejected by main, not stored.
  await expect(call(IPC_INVOKE.mediaScriptSave, 'nope')).rejects.toThrow('Invalid media script')
  await expect(call(IPC_INVOKE.mediaScriptRemove, 'custom-1')).resolves.toEqual(directory)
  await expect(call(IPC_INVOKE.mediaScriptRestore, 'vidu')).resolves.toEqual(directory)
  expect(saveMediaScript).toHaveBeenCalledWith({ id: 'x' })
  expect(removeMediaScript).toHaveBeenCalledWith('custom-1')
  expect(restoreMediaScript).toHaveBeenCalledWith('vidu')
})
