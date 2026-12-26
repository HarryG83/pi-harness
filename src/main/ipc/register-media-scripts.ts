import { IPC_INVOKE } from '@shared/ipc/channels'
import type { ProviderService } from '../services/provider-service'
import type { IpcHandleRegistrar } from './trusted-ipc'

/**
 * Media call script library: list, save (create/replace custom), remove (custom
 * delete or builtin hide) and restore (show a hidden builtin). Main validates
 * the script shape and compiles the source before anything is stored.
 */
export function registerMediaScriptRequests(
  ipc: IpcHandleRegistrar,
  wrap: <T>(run: () => Promise<T>) => Promise<unknown>,
  providers: Pick<
    ProviderService,
    'listMediaScripts' | 'saveMediaScript' | 'removeMediaScript' | 'restoreMediaScript'
  >
) {
  ipc.handle(IPC_INVOKE.mediaScriptList, () => wrap(() => providers.listMediaScripts()))
  ipc.handle(IPC_INVOKE.mediaScriptSave, (_event, input: unknown) =>
    wrap(() => providers.saveMediaScript(input))
  )
  ipc.handle(IPC_INVOKE.mediaScriptRemove, (_event, input: unknown) =>
    wrap(() => providers.removeMediaScript(input))
  )
  ipc.handle(IPC_INVOKE.mediaScriptRestore, (_event, input: unknown) =>
    wrap(() => providers.restoreMediaScript(input))
  )
}
