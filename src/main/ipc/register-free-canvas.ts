import { z } from 'zod'
import { IPC_INVOKE } from '@shared/ipc/channels'
import { freeCanvasShowSchema } from '@shared/free-canvas/schema'
import type { IpcHandleRegistrar } from './trusted-ipc'
import type { FreeCanvasService } from '../free-canvas/free-canvas-service'
import { ValidationError } from '../services/errors'

export function registerFreeCanvasIpc(
  ipc: IpcHandleRegistrar,
  wrapRequest: <T>(fn: () => Promise<T>) => Promise<unknown>,
  service: FreeCanvasService
): void {
  const wrap = <T>(fn: () => Promise<T>): Promise<unknown> => wrapRequest(async () => fn())
  const parse = <T>(schema: z.ZodType<T>, input: unknown, message: string): T => {
    const result = schema.safeParse(input)
    if (!result.success) throw new ValidationError(message, { issues: result.error.issues })
    return result.data
  }
  ipc.handle(IPC_INVOKE.freeCanvasShow, (_event, input) =>
    wrap(() => service.show(parse(freeCanvasShowSchema, input, 'Invalid free canvas bounds.')))
  )
  ipc.handle(IPC_INVOKE.freeCanvasHide, (_event, ...args) =>
    wrap(async () => {
      parse(z.tuple([]), args, 'Unexpected free canvas arguments.')
      service.hide()
    })
  )
}
