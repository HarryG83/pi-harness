import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from './fixtures'

test.describe('Free Canvas', () => {
  test('opens the embedded canvas workbench from its sidebar menu and hides it on other pages', async ({
    page,
    electronApp,
    testUserData
  }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const nativeView = () =>
      electronApp.evaluate(({ BrowserWindow, WebContentsView }) => {
        const window = BrowserWindow.getAllWindows().find(
          (item) => !item.webContents.getURL().includes('overlay.html')
        )
        const child = window?.contentView.children.find(
          (entry): entry is WebContentsView =>
            entry instanceof WebContentsView &&
            entry.webContents.getURL().startsWith('http://127.0.0.1:')
        )
        if (!child) return null
        return {
          url: child.webContents.getURL(),
          visible: child.getVisible(),
          bounds: child.getBounds(),
          title: child.webContents.getTitle()
        }
      })

    await page.locator('a[href="#/canvas"]').click()
    const view = page.getByTestId('free-canvas-view')
    await expect(view).toBeVisible()
    await expect(view).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await expect.poll(async () => (await nativeView())?.visible ?? false).toBe(true)
    const info = (await nativeView())!
    expect(info.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/?$/)
    expect(info.title).toContain('无限画布')
    expect(info.bounds.width).toBeGreaterThan(300)
    expect(info.bounds.height).toBeGreaterThan(300)
    expect(fs.existsSync(path.join(testUserData, 'free-canvas'))).toBe(true)

    const canvasRootText = await electronApp.evaluate(async ({ webContents }) => {
      const content = webContents
        .getAllWebContents()
        .find((item) => item.getURL().startsWith('http://127.0.0.1:'))
      if (!content) return ''
      const deadline = Date.now() + 10_000
      let text = ''
      while (Date.now() < deadline) {
        text = await content.executeJavaScript("document.querySelector('#root')?.innerText ?? ''")
        if (text.trim()) break
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      return text
    })
    expect(canvasRootText.trim().length).toBeGreaterThan(0)
    expect(canvasRootText).not.toContain('暂时无法读取或保存')
    expect(canvasRootText).not.toContain('暂时无法打开工作台')

    const canvasEval = (source: string) =>
      electronApp.evaluate(async ({ webContents }, script) => {
        const content = webContents
          .getAllWebContents()
          .find((item) => item.getURL().startsWith('http://127.0.0.1:'))
        if (!content) throw new Error('canvas web contents missing')
        return content.executeJavaScript(script)
      }, source)

    // The canvas settings dialog no longer offers the plugin manager tab.
    expect(
      await canvasEval(
        "(() => { const button = document.querySelector('button[title=\"配置\"]'); if (!(button instanceof HTMLElement)) throw new Error('config button missing'); button.click(); return true })()"
      )
    ).toBe(true)
    const settingsTabs = () =>
      canvasEval(
        'Array.from(document.querySelectorAll(\'[role="dialog"] [role="tab"]\')).map((el) => el.getAttribute(\'title\'))'
      )
    await expect.poll(async () => ((await settingsTabs()) ?? []).length).toBeGreaterThan(0)
    expect(await settingsTabs()).toEqual(expect.arrayContaining(['渠道', '偏好设置']))
    expect(await settingsTabs()).not.toContain('插件')
    await canvasEval(
      '(() => { const close = document.querySelector(\'[role="dialog"] button[aria-label="关闭"]\'); if (close instanceof HTMLElement) close.click(); return true })()'
    )
    await expect
      .poll(() => canvasEval('Boolean(document.querySelector(\'[role="dialog"]\'))'))
      .toBe(false)

    // The 3D director node is part of the regular canvas create menu, not a plugin.
    await canvasEval(
      "(() => { const mode = Array.from(document.querySelectorAll('[aria-label=\"首页模式\"] button')).find((el) => el.textContent && el.textContent.trim() === '画布'); if (!(mode instanceof HTMLElement)) throw new Error('canvas mode button missing'); mode.click(); return true })()"
    )
    await expect
      .poll(() =>
        canvasEval(
          "Boolean(Array.from(document.querySelectorAll('button')).find((el) => el.textContent && el.textContent.includes('新建画布')))"
        )
      )
      .toBe(true)
    await canvasEval(
      "(() => { const create = Array.from(document.querySelectorAll('button')).find((el) => el.textContent && el.textContent.includes('新建画布')); if (!(create instanceof HTMLElement)) throw new Error('new canvas button missing'); create.click(); return true })()"
    )
    await expect.poll(() => canvasEval("location.pathname.startsWith('/canvas/')")).toBe(true)
    await expect
      .poll(() =>
        canvasEval(
          'Boolean(document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2))'
        )
      )
      .toBe(true)
    await canvasEval(
      "(() => { const x = window.innerWidth / 2; const y = window.innerHeight / 2; const target = document.elementFromPoint(x, y); if (!target) throw new Error('canvas center missing'); target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })); return true })()"
    )
    const createMenuText = () =>
      canvasEval(
        "Array.from(document.querySelectorAll('[data-canvas-no-zoom]')).map((el) => el.textContent || '').join('\\n')"
      )
    await expect.poll(createMenuText).toContain('3D 导演台')
    expect(await createMenuText()).toContain('选择节点')
    expect(await createMenuText()).not.toContain('扩展节点')
    await canvasEval(
      "(() => { const item = Array.from(document.querySelectorAll('[data-canvas-no-zoom] button')).find((el) => el.textContent && el.textContent.includes('3D 导演台')); if (!(item instanceof HTMLElement)) throw new Error('director menu item missing'); item.click(); return true })()"
    )
    await expect
      .poll(() =>
        canvasEval(
          "Array.from(document.querySelectorAll('[data-node-id]')).some((el) => (el.textContent || '').includes('打开导演台'))"
        )
      )
      .toBe(true)

    // Opening the director loads the bundled local page and assets without external requests.
    await canvasEval(
      "(() => { const button = Array.from(document.querySelectorAll('[data-node-id] button')).find((el) => el.textContent && el.textContent.includes('打开导演台')); if (!(button instanceof HTMLElement)) throw new Error('open director button missing'); button.click(); return true })()"
    )
    await expect
      .poll(() =>
        canvasEval(
          "Boolean(document.querySelector('iframe[title=\"3D导演台\"]')) && !document.body.textContent.includes('正在加载 3D 导演台')"
        )
      )
      .toBe(true)
    expect(await canvasEval("document.body.textContent.includes('导演台加载失败')")).toBe(false)
    expect(
      await canvasEval(
        "Array.from(document.querySelectorAll('iframe[title=\"3D导演台\"]')).map((frame) => frame.getAttribute('srcdoc') || '').join('')"
      )
    ).not.toContain('cdn.jsdelivr.net')

    await canvasEval(
      "(() => { const close = Array.from(document.querySelectorAll('button')).find((el) => el.textContent === '关闭导演台'); if (close instanceof HTMLElement) close.click(); return true })()"
    )

    // The workbench keeps a storage event socket open; a dropped upgrade makes
    // it report that storage is unavailable.
    const storageEvents = await electronApp.evaluate(async ({ webContents }) => {
      const content = webContents
        .getAllWebContents()
        .find((item) => item.getURL().startsWith('http://127.0.0.1:'))
      if (!content) return null
      return content.executeJavaScript(
        `new Promise((resolve) => {
          const socket = new WebSocket('ws://' + location.host + '/api/storage/events')
          socket.onmessage = (event) => {
            resolve(String(event.data).slice(0, 80))
            try { socket.close() } catch {}
          }
          socket.onerror = () => resolve('error')
          socket.onclose = () => resolve('closed')
          setTimeout(() => resolve('timeout'), 3000)
        })`
      )
    })
    expect(storageEvents).toBe('{"type":"ready","data":{}}')

    // Storage writes from the workbench reach its server with a matching origin.
    const saved = await electronApp.evaluate(async ({ webContents }) => {
      const content = webContents
        .getAllWebContents()
        .find((item) => item.getURL().startsWith('http://127.0.0.1:'))
      if (!content) return null
      return content.executeJavaScript(
        `fetch('/api/storage/scripts/state', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ value: { state: { pluginScripts: [], scripts: [], removedBuiltinIds: [] }, version: 1 }, clientId: 'e2e' })
        }).then(async (response) => response.status + ' ' + (await response.text()).slice(0, 120))`
      )
    })
    expect(saved).toMatch(/^200 /)

    // The workbench reads its providers from Pi-Harness: a provider created here
    // shows up in the embedded canvas without any canvas-side configuration.
    await page
      .evaluate(async () => {
        await window.piSwitch!.providers.create({
          key: 'e2e-canvas-provider',
          name: 'e2e-canvas-provider',
          displayName: 'E2E Canvas Provider',
          enabled: true,
          protocol: 'openai-completions',
          baseUrl: 'https://api.example.invalid/v1',
          apiKey: { kind: 'literal', literal: 'sk-e2e-fixture' },
          headers: {},
          authHeader: true,
          timeout: null
        })
        await window.piSwitch!.models.create({
          providerId: 'e2e-canvas-provider',
          modelId: 'gpt-image-2',
          displayName: 'gpt-image-2',
          protocol: 'openai-completions',
          enabled: true,
          reasoning: false,
          vision: false,
          tools: false,
          streaming: false,
          contextWindow: null,
          maxOutputTokens: null,
          media: { image: true }
        })
      })
      .catch((error) => {
        throw new Error(`create provider/model: ${String(error)}`)
      })
    const catalog = await electronApp.evaluate(async ({ webContents }) => {
      const content = webContents
        .getAllWebContents()
        .find((item) => item.getURL().startsWith('http://127.0.0.1:'))
      if (!content) return null
      return content.executeJavaScript("fetch('/api/channels').then((response) => response.json())")
    })
    expect(catalog?.channels).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'e2e-canvas-provider',
          name: 'E2E Canvas Provider',
          baseUrl: 'https://api.example.invalid/v1',
          groups: [
            expect.objectContaining({
              id: 'e2e-canvas-provider',
              name: 'E2E Canvas Provider',
              hasApiKey: true,
              models: expect.arrayContaining([{ name: 'gpt-image-2', capability: 'image' }])
            })
          ]
        })
      ])
    )
    // Provider credentials stay in Main; the canvas only sees a placeholder key.
    expect(JSON.stringify(catalog)).not.toContain('sk-e2e-fixture')
    const group = (
      catalog?.channels as Array<{ id: string; groups: Array<{ apiKey: string }> }>
    ).find((channel) => channel.id === 'e2e-canvas-provider')!.groups[0]!
    expect(group.apiKey).toBe('managed-by-pi-harness')

    // A canvas-side model call is executed by Pi-Harness's own services: an
    // unconfigured provider is refused before any upstream request is made.
    const rejected = await electronApp.evaluate(async ({ webContents }) => {
      const content = webContents
        .getAllWebContents()
        .find((item) => item.getURL().startsWith('http://127.0.0.1:'))
      if (!content) return null
      return content.executeJavaScript(
        `fetch('/api/models/execute', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            action: 'image',
            call: { groupId: 'ghost-provider', model: 'gpt-image-2', scriptId: 'x', script: 'y', systemPrompt: '', reasoningEffort: 'auto' },
            prompt: 'hello'
          })
        }).then((response) => response.status + ' ' + response.headers.get('content-type'))`
      )
    })
    expect(rejected).toContain('502 application/json')

    await page.locator('a[href="#/models"]').click()
    await expect(page.getByTestId('model-management-view')).toBeVisible()
    await expect.poll(async () => (await nativeView())?.visible ?? false).toBe(false)

    await page.locator('a[href="#/canvas"]').click()
    await expect(page.getByTestId('free-canvas-view')).toHaveAttribute('data-state', 'ready')
    await expect.poll(async () => (await nativeView())?.visible ?? false).toBe(true)
    expect(errors).toEqual([])
  })
})
