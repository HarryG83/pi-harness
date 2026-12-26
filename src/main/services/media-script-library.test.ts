import { describe, expect, it } from 'vitest'
import { ProviderService, resolveImageScript } from './provider-service'
import { resolveVideoScript } from './video/video-script-adapter'
import { imageCallScripts, videoCallScripts } from '@shared/media-scripts'

function serviceWithLibrary() {
  let meta: Record<string, unknown> = {
    providers: {},
    models: {},
    capabilities: {},
    builtinSkills: { schemaVersion: 1, installed: {} }
  }
  const metadata = {
    read: async () => meta,
    mutate: async ({ apply }: { apply: (meta: Record<string, unknown>) => Record<string, unknown> }) => {
      meta = apply(meta)
      return meta
    },
    write: async (next: Record<string, unknown>) => {
      meta = next
    }
  }
  const config = { read: async () => ({ models: { providers: {} } }) }
  return new ProviderService(config as never, metadata as never)
}

const customScript = {
  id: 'my-image-script',
  name: 'My image script',
  description: 'custom',
  capability: 'image' as const,
  source: 'async function main(params) {\n  return ["data:image/png;base64,AAAA"];\n}'
}

describe('media call script library', () => {
  it('lists builtin scripts and saves, replaces and removes a custom one', async () => {
    const service = serviceWithLibrary()
    const initial = await service.listMediaScripts()
    expect(initial.scripts.map((script) => script.id)).toEqual(
      [...imageCallScripts, ...videoCallScripts].map((script) => script.id)
    )
    expect(initial.customIds).toEqual([])

    const saved = await service.saveMediaScript(customScript)
    expect(saved.customIds).toEqual([customScript.id])
    expect(saved.scripts.find((script) => script.id === customScript.id)).toEqual(customScript)

    // Saving the same id replaces the source in place.
    const replaced = await service.saveMediaScript({
      ...customScript,
      name: 'Renamed script'
    })
    expect(replaced.scripts.filter((script) => script.id === customScript.id)).toHaveLength(1)
    expect(replaced.scripts.find((script) => script.id === customScript.id)?.name).toBe(
      'Renamed script'
    )

    const removed = await service.removeMediaScript(customScript.id)
    expect(removed.customIds).toEqual([])
    expect(removed.scripts.some((script) => script.id === customScript.id)).toBe(false)
  })

  it('refuses a builtin id, an invalid shape and a source that does not compile', async () => {
    const service = serviceWithLibrary()
    await expect(
      service.saveMediaScript({ ...customScript, id: 'openai-image' })
    ).rejects.toThrow(/builtin script id/)
    await expect(service.saveMediaScript({ ...customScript, source: 'const x = 1' })).rejects.toThrow(
      /SCRIPT_ENTRY_REQUIRED/
    )
    await expect(service.saveMediaScript({ ...customScript, capability: 'audio' })).rejects.toThrow(
      /Invalid media script/
    )
    await expect(service.saveMediaScript({ ...customScript, source: '  ' })).rejects.toThrow(
      /Invalid media script/
    )
  })

  it('hides a builtin script and restores it', async () => {
    const service = serviceWithLibrary()
    const hidden = await service.removeMediaScript('vidu')
    expect(hidden.removedBuiltinIds).toEqual(['vidu'])
    expect(hidden.scripts.some((script) => script.id === 'vidu')).toBe(false)
    const restored = await service.restoreMediaScript('vidu')
    expect(restored.removedBuiltinIds).toEqual([])
    expect(restored.scripts.some((script) => script.id === 'vidu')).toBe(true)
  })

  it('resolves models through the library and treats a hidden builtin as unavailable', async () => {
    const service = serviceWithLibrary()
    await service.saveMediaScript(customScript)
    await service.removeMediaScript('vidu')

    const videoLibrary = await service.listMediaScripts()
    expect(
      resolveVideoScript({ scriptId: 'my-image-script', script: customScript.source }, 'https://relay.test/v1')
    ).toEqual({ scriptId: 'my-image-script', source: customScript.source })
    expect(resolveVideoScript({ scriptId: 'my-video', script: customScript.source }, null)).toEqual({
      scriptId: 'my-video',
      source: customScript.source
    })
    expect(() => resolveVideoScript({ scriptId: 'vidu' }, null, videoLibrary)).toThrow(
      /no longer provides/
    )
    expect(resolveVideoScript({ scriptId: 'runway' }, null, videoLibrary)).toMatchObject({
      scriptId: 'runway'
    })

    // Image script resolution reads the same directory.
    expect(resolveImageScript('flux-1.1', 'https://relay.test/v1', undefined, videoLibrary)).toMatchObject({
      id: 'openai-image'
    })
    expect(
      resolveImageScript(
        'flux-1.1',
        'https://relay.test/v1',
        { scriptId: 'my-image-script' },
        videoLibrary
      )
    ).toEqual({ id: 'my-image-script', source: customScript.source })
    expect(() =>
      resolveImageScript(
        'flux-1.1',
        'https://relay.test/v1',
        { scriptId: 'missing-script' },
        videoLibrary
      )
    ).toThrow(/missing-script/)
  })
})
