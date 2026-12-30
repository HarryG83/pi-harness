import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { parse } from '@babel/parser'
import { describe, expect, it } from 'vitest'
import {
  CANVAS_BUNDLE_PATH,
  DIRECTOR_CLIENT_PATH,
  directorNodeClientSource,
  patchCanvasBundle
} from './canvas-bundle-patch'

function bundledWorkbenchScript(): string {
  const require = createRequire(import.meta.url)
  const manifest = require.resolve('@basketikun/infinite-canvas/package.json')
  return readFileSync(
    path.join(path.dirname(manifest), 'dist', 'ui', CANVAS_BUNDLE_PATH.replace(/^\/+/, '')),
    'utf8'
  )
}

describe('canvas bundle patch', () => {
  it('merges the director node into the bundled workbench and drops the plugin settings tab', () => {
    const source = bundledWorkbenchScript()
    const patched = patchCanvasBundle(source)

    expect(patched.pluginTabRemoved).toBe(true)
    expect(patched.versionUpdateRemoved).toBe(true)
    expect(patched.directorBootstrapAdded).toBe(true)
    expect(patched.source).not.toContain('builtin:plugins')
    expect(patched.source).not.toContain('builtin:version')
    expect(patched.source).not.toContain('id:"builtin:version"')
    expect(patched.source).not.toContain('d.jsx(Xdt')
    expect(patched.source).not.toContain('fetch(js.url(Qq))')
    expect(patched.source).toContain('const g=O.useCallback(()=>{c(!0)},[]);return{open:l')
    expect(() => parse(patched.source, { sourceType: 'module' })).not.toThrow()
    expect(patched.source).toContain(DIRECTOR_CLIENT_PATH)
    expect(patched.source).toContain('registerNodeDefinitions:mbe')
    expect(patched.source).toContain('React:O')
    expect(patched.source.length).toBeLessThan(source.length + 1024)

    const again = patchCanvasBundle(patched.source)
    expect(again.pluginTabRemoved).toBe(false)
    expect(again.versionUpdateRemoved).toBe(false)
    expect(again.directorBootstrapAdded).toBe(false)
    expect(again.source).toBe(patched.source)
  })

  it('leaves unknown bundles without plugin tab anchors intact apart from the bootstrap', () => {
    const patched = patchCanvasBundle('export{value as x};')
    expect(patched.pluginTabRemoved).toBe(false)
    expect(patched.versionUpdateRemoved).toBe(false)
    expect(patched.directorBootstrapAdded).toBe(true)
    expect(patched.source.startsWith('export{value as x};')).toBe(true)
  })

  it('bundles the local director page, model and license notice', () => {
    const root = path.resolve(
      import.meta.dirname,
      '../../..',
      'resources',
      'free-canvas',
      'director'
    )
    const html = readFileSync(path.join(root, 'index.html'), 'utf8')
    const script = html.match(/<script[^>]+src=["']([^"']+)["']/i)?.[1]
    const style = html.match(/<link[^>]+href=["']([^"']+)["']/i)?.[1]
    expect(script).toBeTruthy()
    expect(style).toBeTruthy()
    for (const asset of [script!, style!]) {
      expect(asset.startsWith('/director/')).toBe(true)
      expect(existsSync(path.join(root, asset.slice('/director/'.length)))).toBe(true)
    }
    expect(existsSync(path.join(root, 'models', 'ue-mannequin-retopology.glb'))).toBe(true)
    expect(existsSync(path.join(root, 'models', 'ue-mannequin-retopology.license.txt'))).toBe(true)
  })

  it('ships a director node module the workbench can import', async () => {
    const source = directorNodeClientSource()
    expect(() => parse(source, { sourceType: 'module' })).not.toThrow()
    expect(source).toContain("type: 'director:scene'")
    expect(source).toContain('3D 导演台')
    expect(source).toContain('storyai:director')
    expect(source).toContain('ctx.transact(ops)')
    expect(source).not.toContain('ctx.applyOps')
    expect(source).not.toContain('jsdelivr.net')
    expect(source).not.toContain('raw.githubusercontent.com')
    expect(source).toContain("'/director'")

    const dataUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
    const module = (await import(/* @vite-ignore */ dataUrl)) as {
      install: (runtime: Record<string, unknown>) => void
    }
    const registered: Array<Record<string, unknown>> = []
    module.install({
      React: { createElement: () => null },
      registerNodeDefinitions: (definitions: Array<Record<string, unknown>>) => {
        registered.push(...definitions)
      }
    })
    expect(registered).toHaveLength(1)
    expect(registered[0]).toMatchObject({
      type: 'director:scene',
      title: '3D 导演台',
      icon: '🎬',
      hasSourceHandle: true,
      hidePanel: true,
      defaultSize: { width: 360, height: 260 },
      defaultMetadata: { directorProject: null }
    })
    expect(typeof registered[0]!.Content).toBe('function')
  })
})
