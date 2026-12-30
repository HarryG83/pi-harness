import { WebContentsView, shell, type BrowserWindow, type Session } from 'electron'
import { fork, type ChildProcess, type ForkOptions } from 'node:child_process'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import path from 'node:path'
import { IPC_EVENT } from '@shared/ipc/channels'
import {
  freeCanvasFailureReasonSchema,
  type FreeCanvasBounds,
  type FreeCanvasFailureReason,
  type FreeCanvasShowInput,
  type FreeCanvasShowResult
} from '@shared/free-canvas/schema'
import { AppError } from '../services/errors'
import { log, redactSecretText } from '../services/logger'
import { FreeCanvasProxy, type FreeCanvasProxyDeps } from './free-canvas-proxy'

const CANVAS_PARTITION = 'persist:pi-harness-free-canvas'
const CANVAS_PERMISSIONS = new Set(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen'])
const STARTUP_ATTEMPTS = 2
const SHUTDOWN_GRACE_MS = 4000

type SpawnCanvas = (entry: string, args: string[], options: ForkOptions) => ChildProcess

export interface FreeCanvasServiceOptions {
  dataDirectory: string
  getWindow: () => BrowserWindow | null
  /** Pi-Harness providers, models and video service the workbench shares with the media pages. */
  providers?: FreeCanvasProxyDeps
  /** Bundled 3D director page and assets served through the loopback proxy. */
  directorAssetsDirectory?: string
  /** Test seams: production resolves the bundled package and forks this runtime. */
  resolveEntry?: () => string
  spawnCanvas?: SpawnCanvas
  allocatePort?: () => Promise<number>
}

class FreeCanvasStartError extends AppError {
  constructor(readonly reason: FreeCanvasFailureReason) {
    super('PROCESS_FAILED', `Free canvas failed to start (${reason}).`, { reason }, undefined, {
      userMessage: 'Free canvas failed to start.'
    })
  }
}

function resolveCanvasEntry(): string {
  const require = createRequire(import.meta.url)
  const manifest = require.resolve('@basketikun/infinite-canvas/package.json')
  return path.join(path.dirname(manifest), 'dist/index.js')
}

function allocateLocalPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close((error) => {
        if (error) reject(error)
        else if (port > 0) resolve(port)
        else reject(new Error('Could not allocate a local port'))
      })
    })
  })
}

function defaultSpawnCanvas(entry: string, args: string[], options: ForkOptions): ChildProcess {
  return fork(entry, args, {
    ...options,
    execPath: process.execPath,
    windowsHide: true
  })
}

function normalizeFailureReason(code: unknown): FreeCanvasFailureReason {
  const parsed = freeCanvasFailureReasonSchema.safeParse(code)
  return parsed.success ? parsed.data : 'START_FAILED'
}

function isCanvasOrigin(value: string | undefined, origin: string): boolean {
  if (!value) return false
  try {
    return new URL(value).origin === origin
  } catch {
    return false
  }
}

export class FreeCanvasService {
  private view: WebContentsView | null = null
  private owner: BrowserWindow | null = null
  private child: ChildProcess | null = null
  /** The bundled workbench server, reached only through the proxy. */
  private upstreamUrl: string | null = null
  /** The loopback address the embedded view loads. */
  private url: string | null = null
  private proxy: FreeCanvasProxy | null = null
  private starting: Promise<string> | null = null
  private loadedUrl: string | null = null
  private loadingUrl: string | null = null
  private loadingPromise: Promise<void> | null = null
  private bounds: FreeCanvasBounds | null = null
  private visible = false
  private stopping = false

  private readonly onOwnerNavigation = (details: {
    isMainFrame: boolean
    isSameDocument: boolean
  }): void => {
    if (details.isMainFrame && !details.isSameDocument) this.hide()
  }
  private readonly onOwnerClosed = (): void => this.destroyView()

  constructor(private readonly options: FreeCanvasServiceOptions) {}

  async show(input: FreeCanvasShowInput): Promise<FreeCanvasShowResult> {
    const owner = this.options.getWindow()
    if (!owner || owner.isDestroyed()) throw new Error('Main window is unavailable.')
    this.bounds = input.bounds
    this.visible = input.bounds.width > 0 && input.bounds.height > 0
    if (!this.visible) {
      this.view?.setVisible(false)
      return { url: this.url ?? '' }
    }
    const url = await this.ensureServer()
    const currentOwner = this.options.getWindow()
    if (!currentOwner || currentOwner.isDestroyed()) throw new Error('Main window is unavailable.')
    const view = this.ensureView(currentOwner, url)
    if (this.loadedUrl !== url) {
      if (this.loadingUrl === url && this.loadingPromise) {
        await this.loadingPromise
      } else {
        this.loadingUrl = url
        const loading = view.webContents.loadURL(url).then(() => {
          if (this.view === view) this.loadedUrl = url
        })
        this.loadingPromise = loading
        try {
          await loading
        } finally {
          if (this.loadingUrl === url) {
            this.loadingUrl = null
            this.loadingPromise = null
          }
        }
      }
    }
    if (this.view !== view || this.url !== url) return { url }
    this.applyBounds()
    return { url }
  }

  hide(): void {
    this.visible = false
    this.bounds = null
    this.view?.setVisible(false)
  }

  async stop(): Promise<void> {
    this.stopping = true
    this.destroyView()
    const child = this.child
    this.child = null
    this.upstreamUrl = null
    this.url = null
    this.starting = null
    this.loadedUrl = null
    this.loadingUrl = null
    this.loadingPromise = null
    this.bounds = null
    this.visible = false
    await this.stopProxy()
    if (!child) return
    if (child.connected) child.disconnect()
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve()
        return
      }
      const timer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill()
        resolve()
      }, SHUTDOWN_GRACE_MS)
      timer.unref?.()
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  private ensureServer(): Promise<string> {
    if (this.url && this.child) return Promise.resolve(this.url)
    if (this.starting) return this.starting
    const starting = this.startServer()
    this.starting = starting
    const clear = (): void => {
      if (this.starting === starting) this.starting = null
    }
    starting.then(clear, clear)
    return starting
  }

  private async startServer(): Promise<string> {
    let lastError: unknown
    for (let attempt = 0; attempt < STARTUP_ATTEMPTS; attempt += 1) {
      try {
        const port = await (this.options.allocatePort ?? allocateLocalPort)()
        const started = await this.startOnPort(port)
        this.child = started.child
        this.upstreamUrl = started.url
        this.url = this.options.providers ? await this.startProxy(started.url) : started.url
        this.attachLifecycle(started.child)
        log.app.info('free canvas server ready', { url: started.url })
        return this.url
      } catch (error) {
        lastError = error
        await this.stopProxy()
        this.child?.kill()
        this.child = null
        this.upstreamUrl = null
        this.url = null
        const reason = error instanceof FreeCanvasStartError ? error.reason : 'START_FAILED'
        if (reason === 'EADDRINUSE' && attempt + 1 < STARTUP_ATTEMPTS) continue
        if (!(error instanceof FreeCanvasStartError)) {
          lastError = new FreeCanvasStartError('START_FAILED')
        }
        break
      }
    }
    const reason = lastError instanceof FreeCanvasStartError ? lastError.reason : 'START_FAILED'
    throw new FreeCanvasStartError(reason)
  }

  /** The view loads the proxy; it overlays the Pi-Harness provider catalog. */
  private async startProxy(upstreamUrl: string): Promise<string> {
    const deps = this.options.providers
    if (!deps) return upstreamUrl
    const proxy = new FreeCanvasProxy(
      deps,
      () => this.upstreamUrl ?? upstreamUrl,
      this.options.directorAssetsDirectory
    )
    const port = await (this.options.allocatePort ?? allocateLocalPort)()
    try {
      const url = await proxy.start(port)
      this.proxy = proxy
      return url
    } catch (error) {
      await proxy.stop().catch(() => undefined)
      throw error
    }
  }

  private async stopProxy(): Promise<void> {
    const proxy = this.proxy
    this.proxy = null
    if (proxy) await proxy.stop().catch(() => undefined)
  }

  private startOnPort(port: number): Promise<{ child: ChildProcess; url: string }> {
    return new Promise((resolve, reject) => {
      const entry = (this.options.resolveEntry ?? resolveCanvasEntry)()
      const spawnCanvas = this.options.spawnCanvas ?? defaultSpawnCanvas
      let child: ChildProcess
      try {
        child = spawnCanvas(
          entry,
          ['serve', '--data-dir', this.options.dataDirectory, '--port', String(port)],
          {
            env: {
              ...process.env,
              ELECTRON_RUN_AS_NODE: '1',
              INFINITE_CANVAS_DESKTOP_HOST: '1',
              HOME: path.join(this.options.dataDirectory, 'home'),
              USERPROFILE: path.join(this.options.dataDirectory, 'home')
            },
            stdio: ['ignore', 'pipe', 'pipe', 'ipc']
          }
        )
      } catch (error) {
        log.app.warn('free canvas server spawn failed', error)
        reject(new FreeCanvasStartError('START_FAILED'))
        return
      }
      let stderrTail = ''
      child.stdout?.resume()
      child.stderr?.setEncoding('utf8')
      child.stderr?.on('data', (chunk: string) => {
        stderrTail = `${stderrTail}${chunk}`.slice(-2000)
      })
      let settled = false
      const cleanup = (): void => {
        child.off('message', onMessage)
        child.off('exit', onExit)
        child.off('error', onError)
      }
      const fail = (reason: FreeCanvasFailureReason): void => {
        if (settled) return
        settled = true
        cleanup()
        if (child.exitCode === null && child.signalCode === null) child.kill()
        log.app.warn('free canvas server failed to start', {
          reason,
          detail: redactSecretText(stderrTail.trim())
        })
        reject(new FreeCanvasStartError(reason))
      }
      const onMessage = (message: unknown): void => {
        if (!message || typeof message !== 'object') return
        const payload = message as { type?: unknown; url?: unknown; code?: unknown }
        if (payload.type === 'ready') {
          if (typeof payload.url !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(payload.url)) {
            fail('START_FAILED')
            return
          }
          if (settled) return
          settled = true
          cleanup()
          resolve({ child, url: payload.url })
        } else if (payload.type === 'failed') {
          fail(normalizeFailureReason(payload.code))
        }
      }
      const onExit = (): void => fail('START_FAILED')
      const onError = (): void => fail('START_FAILED')
      child.on('message', onMessage)
      child.once('exit', onExit)
      child.once('error', onError)
    })
  }

  private attachLifecycle(child: ChildProcess): void {
    let reported = false
    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (this.child !== child) return
      this.child = null
      this.upstreamUrl = null
      this.url = null
      void this.stopProxy()
      this.loadedUrl = null
      this.loadingUrl = null
      this.loadingPromise = null
      this.starting = null
      if (this.stopping) return
      reported = true
      log.app.warn('free canvas server exited unexpectedly', { code, signal })
      this.destroyView()
      const owner = this.options.getWindow()
      if (owner && !owner.isDestroyed()) {
        owner.webContents.send(IPC_EVENT.freeCanvasFailed, { reason: 'START_FAILED' })
      }
    }
    const onError = (error: Error): void => {
      if (!reported) log.app.warn('free canvas server process error', error)
    }
    child.once('exit', onExit)
    child.on('error', onError)
  }

  private ensureView(owner: BrowserWindow, url: string): WebContentsView {
    if (this.view && this.owner === owner && !this.view.webContents.isDestroyed()) {
      return this.view
    }
    this.destroyView()
    const view = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false,
        partition: CANVAS_PARTITION
      }
    })
    this.view = view
    this.owner = owner
    this.loadedUrl = null
    this.loadingUrl = null
    this.loadingPromise = null
    const origin = new URL(url).origin
    const contents = view.webContents
    view.setVisible(false)
    view.setBackgroundColor('#0b0b0d')
    owner.contentView.addChildView(view)
    owner.on('closed', this.onOwnerClosed)
    owner.webContents.on('did-start-navigation', this.onOwnerNavigation)
    contents.setWindowOpenHandler(({ url: target }) => {
      if (/^https?:/i.test(target) && !isCanvasOrigin(target, origin)) {
        void shell.openExternal(target).catch(() => undefined)
      }
      return { action: 'deny' }
    })
    contents.on('will-navigate', (event, target) => {
      if (!isCanvasOrigin(target, origin)) event.preventDefault()
    })
    contents.on('will-redirect', (event, target) => {
      if (!isCanvasOrigin(target, origin)) event.preventDefault()
    })
    contents.on('will-attach-webview', (event) => event.preventDefault())
    const allowedPermission = (requester: unknown, permission: string, target?: string): boolean =>
      requester === contents && isCanvasOrigin(target, origin) && CANVAS_PERMISSIONS.has(permission)
    const session = contents.session
    this.secureCanvasSession(session, origin, allowedPermission)
    return view
  }

  private secureCanvasSession(
    session: Session,
    origin: string,
    allowed: (requester: unknown, permission: string, target?: string) => boolean
  ): void {
    session.setPermissionCheckHandler((requester, permission, requestingOrigin, details) =>
      allowed(requester, permission, requestingOrigin || details.requestingUrl)
    )
    session.setPermissionRequestHandler((requester, permission, callback, details) => {
      callback(allowed(requester, permission, details.requestingUrl))
    })
  }

  private applyBounds(): void {
    const view = this.view
    const owner = this.owner
    const bounds = this.bounds
    if (!view || !owner || owner.isDestroyed() || view.webContents.isDestroyed() || !bounds) {
      view?.setVisible(false)
      return
    }
    const [width, height] = owner.getContentSize()
    const x = Math.min(bounds.x, width)
    const y = Math.min(bounds.y, height)
    const visibleWidth = Math.max(0, Math.min(bounds.width, width - x))
    const visibleHeight = Math.max(0, Math.min(bounds.height, height - y))
    view.setBounds({ x, y, width: visibleWidth, height: visibleHeight })
    view.setVisible(
      this.visible && this.loadedUrl === this.url && visibleWidth > 0 && visibleHeight > 0
    )
  }

  private destroyView(): void {
    const view = this.view
    const owner = this.owner
    this.view = null
    this.owner = null
    this.loadedUrl = null
    this.loadingUrl = null
    this.loadingPromise = null
    if (owner && !owner.isDestroyed()) {
      owner.off('closed', this.onOwnerClosed)
      owner.webContents.off('did-start-navigation', this.onOwnerNavigation)
      if (view) {
        try {
          owner.contentView.removeChildView(view)
        } catch {
          // The owner may already be tearing down its view hierarchy.
        }
      }
    }
    if (view && !view.webContents.isDestroyed()) {
      try {
        view.webContents.close()
      } catch {
        // The renderer is already gone during window shutdown.
      }
    }
  }
}
