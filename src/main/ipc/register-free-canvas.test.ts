import { expect, it, vi } from 'vitest'
import { registerFreeCanvasIpc } from './register-free-canvas'
import { IPC_INVOKE } from '@shared/ipc/channels'
import type { IpcHandleRegistrar } from './trusted-ipc'
import type { FreeCanvasService } from '../free-canvas/free-canvas-service'

it('validates free canvas IPC requests before reaching the service', async () => {
  const handlers = new Map<string, (_event: unknown, ...args: unknown[]) => Promise<unknown>>()
  const ipc = {
    handle: (channel: string, handler: unknown) =>
      handlers.set(channel, handler as (_event: unknown, ...args: unknown[]) => Promise<unknown>)
  } as IpcHandleRegistrar
  const show = vi.fn(async () => ({ url: 'http://127.0.0.1:4000' }))
  const hide = vi.fn()
  registerFreeCanvasIpc(ipc, (fn) => fn(), { show, hide } as unknown as FreeCanvasService)
  expect(handlers.size).toBe(2)

  for (const invalid of [
    undefined,
    {},
    { bounds: { x: 0, y: 0, width: 10 } },
    { bounds: { x: -1, y: 0, width: 10, height: 10 } },
    { bounds: { x: 0.5, y: 0, width: 10, height: 10 } },
    { bounds: { x: 0, y: 0, width: 10, height: 10, extra: true } },
    { bounds: { x: 0, y: 0, width: 20000, height: 10 } }
  ]) {
    await expect(handlers.get(IPC_INVOKE.freeCanvasShow)!({}, invalid)).rejects.toThrow('Invalid')
  }
  expect(show).not.toHaveBeenCalled()

  const bounds = { x: 10, y: 20, width: 500, height: 400 }
  await expect(handlers.get(IPC_INVOKE.freeCanvasShow)!({}, { bounds })).resolves.toEqual({
    url: 'http://127.0.0.1:4000'
  })
  expect(show).toHaveBeenCalledWith({ bounds })

  await expect(handlers.get(IPC_INVOKE.freeCanvasHide)!({}, 'unexpected')).rejects.toThrow(
    'Unexpected'
  )
  expect(hide).not.toHaveBeenCalled()
  await handlers.get(IPC_INVOKE.freeCanvasHide)!({})
  expect(hide).toHaveBeenCalledTimes(1)
})
