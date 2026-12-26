import { imageCallScripts } from './image'
import { videoCallScripts } from './video'
import type { MediaCallScript, MediaScriptCapability } from './types'

export * from './types'
export { createMediaScriptSource } from './source'
export { imageCallScripts } from './image'
export { videoCallScripts } from './video'

export const mediaCallScripts: MediaCallScript[] = [...imageCallScripts, ...videoCallScripts]

/** Builtin scripts, in menu order. */
export function mediaScriptsFor(capability: MediaScriptCapability): MediaCallScript[] {
  return mediaCallScripts.filter((script) => script.capability === capability)
}

export function findMediaScript(
  id: string | undefined | null,
  capability?: MediaScriptCapability
): MediaCallScript | undefined {
  if (!id) return undefined
  const script = mediaCallScripts.find((entry) => entry.id === id)
  if (!script) return undefined
  if (capability && script.capability !== capability) return undefined
  return script
}

/**
 * The user's script library, the way infinite-canvas keeps it: builtin scripts
 * can be hidden and custom scripts added, and every model points at a script
 * id in this shared directory instead of carrying its own copy.
 */
export interface MediaScriptLibrary {
  scripts: MediaCallScript[]
  removedBuiltinIds: string[]
}

export const EMPTY_SCRIPT_LIBRARY: MediaScriptLibrary = { scripts: [], removedBuiltinIds: [] }

/** What the model dialog can pick for one capability: visible builtins + custom scripts. */
export function libraryScripts(
  capability: MediaScriptCapability,
  library?: MediaScriptLibrary
): MediaCallScript[] {
  const removed = new Set(library?.removedBuiltinIds ?? [])
  const custom = (library?.scripts ?? []).filter((script) => script.capability === capability)
  const customIds = new Set(custom.map((script) => script.id))
  const builtins = mediaScriptsFor(capability).filter(
    (script) => !removed.has(script.id) && !customIds.has(script.id)
  )
  return [...builtins, ...custom]
}

export function findLibraryScript(
  id: string | undefined | null,
  capability: MediaScriptCapability,
  library?: MediaScriptLibrary
): MediaCallScript | undefined {
  if (!id) return undefined
  const custom = (library?.scripts ?? []).find(
    (script) => script.id === id && script.capability === capability
  )
  if (custom) return custom
  const builtin = findMediaScript(id, capability)
  if (!builtin) return undefined
  if ((library?.removedBuiltinIds ?? []).includes(id)) return undefined
  return builtin
}

/** The directory the media-script library IPC returns (scripts + what is hidden). */
export interface MediaScriptDirectory {
  /** Visible scripts (builtin not removed + custom), by capability order. */
  scripts: MediaCallScript[]
  /** Builtin ids currently hidden (restorable). */
  removedBuiltinIds: string[]
  /** Ids of user scripts (editable / removable). */
  customIds: string[]
}

export function buildScriptDirectory(library?: MediaScriptLibrary): MediaScriptDirectory {
  const removed = new Set(library?.removedBuiltinIds ?? [])
  const custom = library?.scripts ?? []
  const customIds = new Set(custom.map((script) => script.id))
  const builtins = mediaCallScripts.filter(
    (script) => !removed.has(script.id) && !customIds.has(script.id)
  )
  return {
    scripts: [...builtins, ...custom],
    removedBuiltinIds: [...removed].filter((id) => Boolean(findMediaScript(id))),
    customIds: [...customIds]
  }
}

export const DEFAULT_IMAGE_SCRIPT_ID = 'openai-image'
export const DEFAULT_VIDEO_SCRIPT_ID = 'openai-videos'
