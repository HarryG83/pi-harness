import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChildProcess } from 'node:child_process'
import { IPC_EVENT } from '@shared/ipc/channels'

const harness = vi.hoisted(() => {
  class Emitter {
    private listeners = new Map<string, Array<(...args: unknown[]) => void>>()
    on(event: string, listener: (...args: unknown[]) => void): this {
      const list = this.listeners.get(event) ?? []
      list.push(listener)
      this.listeners.set(event, list)
      return this
    }
    once(event: string, listener: (...args: unknown[]) => void): this {
      const wrapper = (...args: unknown[]): void => {
        this.off(event, wrapper)
        listener(...args)
      }
      return this.on(event, wrapper)
    }
    off(event: string, listener: (...args: unknown[]) => void): this {
      const list = this.listeners.get(event)
      if (!list) return this
      const next = list.filter((entry) => entry !== listener)
      if (next.length) this.listeners.set(event, next)
      else this.listeners.delete(event)
      return this
    }
    emit(event: string, ...args: unknown[]): void {
      for (const listener of [...(this.listeners.get(event) ?? [])]) listener(...args)
    }
  }

  class FakeStream extends Emitter {
    setEncoding = vi.fn()
    resume = vi.fn()
  }

  class FakeChild extends Emitter {
    connected = true
    exitCode: number | null = null
    signalCode: NodeJS.Signals | null = null
    stdout = new FakeStream()
    stderr = new FakeStream()
    killed = false
    disconnected = false
    kill = vi.fn(() => {
      this.killed = true
      this.exitCode = 1
      this.emit('exit', 1, null)
      return true
    })
    disconnect = vi.fn(() => {
      this.connected = false
      this.disconnected = true
      queueMicrotask(() => {
        if (this.exitCode === null) {
          this.exitCode = 0
          this.emit('exit', 0, null)
        }
      })
    })
  }

  class FakeSession {
    checkHandler: ((...args: unknown[]) => boolean) | null = null
    requestHandler: ((...args: unknown[]) => void) | null = null
    setPermissionCheckHandler(handler: (...args: unknown[]) => boolean): void {
      this.checkHandler = handler
    }
    setPermissionRequestHandler(handler: (...args: unknown[]) => void): void {
      this.requestHandler = handler
    }
  }

  class FakeContents extends Emitter {
    url = ''
    destroyed = false
    session = new FakeSession()
    loadURL = vi.fn(async (url: string) => {
      this.url = url
    })
    isDestroyed(): boolean {
      return this.destroyed
    }
    close = vi.fn(() => {
      this.destroyed = true
    })
    setWindowOpenHandler = vi.fn()
  }

  class FakeView {
    webContents = new FakeContents()
    visible = true
    bounds: { x: number; y: number; width: number; height: number } | null = null
    backgroundColor = ''
    constructor(readonly options: unknown) {
      views.push(this)
    }
    setVisible(visible: boolean): void {
      this.visible = visible
    }
    setBounds(bounds: { x: number; y: number; width: number; height: number }): void {
      this.bounds = bounds
    }
    setBackgroundColor(color: string): void {
      this.backgroundColor = color
    }
  }

  const views: FakeView[] = []
  const openExternal = vi.fn(async () => undefined)
  return { Emitter, FakeChild, FakeContents, FakeView, views, openExternal }
})

vi.mock('electron', () => ({
  WebContentsView: harness.FakeView,
  shell: { openExternal: harness.openExternal }
}))

import { FreeCanvasService } from './free-canvas-service'

class FakeWindow extends harness.Emitter {
  destroyed = false
  children: unknown[] = []
  sent: Array<{ channel: string; payload: unknown }> = []
  contentView = {
    addChildView: vi.fn((view: unknown) => this.children.push(view)),
    removeChildView: vi.fn((view: unknown) => {
      this.children = this.children.filter((entry) => entry !== view)
    })
  }
  webContents = Object.assign(new harness.Emitter(), {
    send: vi.fn((channel: string, payload: unknown) => {
      this.sent.push({ channel, payload })
    })
  })
  isDestroyed(): boolean {
    return this.destroyed
  }
  getContentSize(): number[] {
    return [1200, 800]
  }
}

function createService(
  overrides: {
    spawn?: (entry: string, args: string[], options: unknown) => ChildProcess
    allocatePort?: () => Promise<number>
    window?: FakeWindow
  } = {}
) {
  const window = overrides.window ?? new FakeWindow()
  const spawnCanvas = vi.fn(
    overrides.spawn ??
      ((entry: string, args: string[], _options: unknown) => {
        const child = new harness.FakeChild()
        const url = `http://127.0.0.1:${args[args.indexOf('--port') + 1]}`
        queueMicrotask(() => child.emit('message', { type: 'ready', url }))
        return child as unknown as ChildProcess
      })
  )
  const allocatePort = vi.fn(overrides.allocatePort ?? (async () => 45678))
  const service = new FreeCanvasService({
    dataDirectory: '/tmp/free-canvas-test',
    getWindow: () => window as never,
    resolveEntry: () => '/pkg/infinite-canvas/dist/index.js',
    spawnCanvas: spawnCanvas as never,
    allocatePort
  })
  return { service, window, spawnCanvas, allocatePort }
}

afterEach(() => {
  harness.views.length = 0
  vi.clearAllMocks()
})

describe('FreeCanvasService', () => {
  it('starts the bundled workbench once and tracks the embedded view bounds', async () => {
    const { service, window, spawnCanvas, allocatePort } = createService()
    const result = await service.show({
      bounds: { x: 40, y: 60, width: 700, height: 500 }
    })
    expect(result.url).toBe('http://127.0.0.1:45678')
    expect(allocatePort).toHaveBeenCalledTimes(1)
    expect(spawnCanvas).toHaveBeenCalledTimes(1)
    const [entry, args, options] = spawnCanvas.mock.calls[0] as unknown as [
      string,
      string[],
      { env: Record<string, string>; stdio: string[] }
    ]
    expect(entry).toBe('/pkg/infinite-canvas/dist/index.js')
    expect(args).toEqual(['serve', '--data-dir', '/tmp/free-canvas-test', '--port', '45678'])
    expect(options.env).toMatchObject({
      ELECTRON_RUN_AS_NODE: '1',
      INFINITE_CANVAS_DESKTOP_HOST: '1'
    })
    expect(options.stdio).toEqual(['ignore', 'pipe', 'pipe', 'ipc'])
    const view = harness.views[0]!
    expect(view.options).toMatchObject({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        partition: 'persist:pi-harness-free-canvas'
      }
    })
    expect(view.webContents.loadURL).toHaveBeenCalledWith('http://127.0.0.1:45678')
    expect(view.bounds).toEqual({ x: 40, y: 60, width: 700, height: 500 })
    expect(view.visible).toBe(true)
    expect(window.children).toEqual([view])

    await service.show({ bounds: { x: 40, y: 60, width: 1400, height: 1000 } })
    expect(spawnCanvas).toHaveBeenCalledTimes(1)
    expect(view.bounds).toEqual({ x: 40, y: 60, width: 1160, height: 740 })
    expect(view.visible).toBe(true)

    service.hide()
    expect(view.visible).toBe(false)
    await service.stop()
  })

  it('allows only same-origin clipboard and fullscreen permissions in the canvas session', async () => {
    const { service } = createService()
    await service.show({ bounds: { x: 0, y: 0, width: 400, height: 300 } })
    const contents = harness.views[0]!.webContents
    const check = contents.session.checkHandler!
    expect(check(contents, 'clipboard-read', 'http://127.0.0.1:45678', {})).toBe(true)
    expect(check(contents, 'fullscreen', 'http://127.0.0.1:45678/path', {})).toBe(true)
    expect(check(contents, 'media', 'http://127.0.0.1:45678', {})).toBe(false)
    expect(check(contents, 'clipboard-read', 'https://example.com', {})).toBe(false)
    expect(check({}, 'clipboard-read', 'http://127.0.0.1:45678', {})).toBe(false)
    await service.stop()
  })

  it('retries on a new local port when the first port is already in use', async () => {
    let attempts = 0
    const { service, spawnCanvas, allocatePort } = createService({
      allocatePort: async () => (attempts === 0 ? 4100 : 4200),
      spawn: (_entry, args) => {
        attempts += 1
        const child = new harness.FakeChild()
        if (attempts === 1) {
          queueMicrotask(() => child.emit('message', { type: 'failed', code: 'EADDRINUSE' }))
        } else {
          const url = `http://127.0.0.1:${args[args.indexOf('--port') + 1]}`
          queueMicrotask(() => child.emit('message', { type: 'ready', url }))
        }
        return child as unknown as ChildProcess
      }
    })
    const result = await service.show({ bounds: { x: 0, y: 0, width: 100, height: 100 } })
    expect(allocatePort).toHaveBeenCalledTimes(2)
    expect(spawnCanvas).toHaveBeenCalledTimes(2)
    expect(result.url).toBe('http://127.0.0.1:4200')
    await service.stop()
  })

  it('reports startup failures and notifies the window when the server exits unexpectedly', async () => {
    const lockedChild = new harness.FakeChild()
    const failing = createService({
      spawn: () => {
        queueMicrotask(() =>
          lockedChild.emit('message', { type: 'failed', code: 'WORKSPACE_LOCKED' })
        )
        return lockedChild as unknown as ChildProcess
      }
    })
    await expect(
      failing.service.show({ bounds: { x: 0, y: 0, width: 100, height: 100 } })
    ).rejects.toMatchObject({ details: { reason: 'WORKSPACE_LOCKED' } })
    expect(lockedChild.kill).toHaveBeenCalled()

    const child = new harness.FakeChild()
    const running = createService({
      spawn: (_entry, args) => {
        const url = `http://127.0.0.1:${args[args.indexOf('--port') + 1]}`
        queueMicrotask(() => child.emit('message', { type: 'ready', url }))
        return child as unknown as ChildProcess
      }
    })
    await running.service.show({ bounds: { x: 0, y: 0, width: 100, height: 100 } })
    child.exitCode = 1
    child.emit('exit', 1, null)
    expect(running.window.sent).toContainEqual({
      channel: IPC_EVENT.freeCanvasFailed,
      payload: { reason: 'START_FAILED' }
    })
    expect(harness.views[0]!.webContents.close).toHaveBeenCalled()
  })
})
