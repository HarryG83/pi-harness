import { shallowRef } from 'vue'
import { festivalPreferences } from '@shared/market/theme-scene'
import type { ThemePackVariant } from '@shared/market/theme-manifest'
import type { ThemeScene, ScenePreferences } from '@shared/market/theme-scene'
import type { MascotStyle } from '@shared/constants/mascot'
import { resolveMascotStyle, STARSHIP_COCKPIT_MASCOT_STYLE } from '@shared/constants/mascot'
import { marketFileUrl } from '@shared/market/urls'
import { setInstalledThemePackStyles, themePackForStyle } from '@shared/market/style-packs'
import {
  getCustomVisualSkin,
  getVisualSkin,
  setInstalledVisualSkins,
  type VisualSkin
} from './skin-catalog'
import type { CustomSkinTokenKey } from '@shared/types/custom-skin'

const installedScenes = new Map<string, ThemeScene>()
const installedPacks = new Set<string>()
const installedPets = new Set<string>()
let installCatalogReady = false
const installedThemeImages = new Map<string, string>()
// Material slots are shared by skins. Only the selected variant can populate them.
const skinImages = new Map<string, Map<string, string>>()
const appliedSlots = new Set<string>()

const installedThemeVariantMap = new Map<string, InstalledThemeVariantInfo>()
let installedThemeVariantList: InstalledThemeVariantInfo[] = []

function applySkinImages(root: HTMLElement): void {
  const images = skinImages.get(root.dataset.visualSkin ?? '')
  for (const key of appliedSlots) {
    if (!images?.has(key)) root.style.removeProperty(key)
  }
  appliedSlots.clear()
  images?.forEach((url, key) => {
    root.style.setProperty(key, `url("${url}")`)
    appliedSlots.add(key)
  })
}

/** Bumped when the installed catalog changes so settings previews re-render. */
export const installRevision = shallowRef(0)

export interface InstalledThemeVariantAsset {
  id: string
  skinId: string
  name?: string
  appearance: 'dark' | 'light'
  portrait: boolean
  accent?: string
  frameWidth?: number
  frameHeight?: number
  portraitAsset?: string
  startup?: boolean
  scene?: ThemeScene
  cssImages?: Record<string, string>
}

export interface InstalledThemeVariantInfo extends InstalledThemeVariantAsset {
  packId: string
  packName?: string
  packDescription?: string
  preview?: string
}

export interface InstalledThemeAsset {
  packId: string
  name?: string
  description?: string
  preview?: string
  styles: string[]
  variants?: InstalledThemeVariantAsset[]
  cssImages?: Record<string, string>
  startup?: boolean
}

export function setInstalledThemeAssets(themes: InstalledThemeAsset[] | null): void {
  installedScenes.clear()
  skinImages.clear()
  installedPacks.clear()
  installedThemeVariantMap.clear()
  installedThemeVariantList = []
  installCatalogReady = themes !== null

  // Register pack/style mappings and visual metadata first so later lookups resolve new packs.
  const packStyles: Array<{ style: string; packId: string }> = []
  const skinEntries: Array<{ styles: string[]; skin: VisualSkin }> = []
  const seenVariants = new Set<string>()
  for (const theme of themes ?? []) {
    installedPacks.add(theme.packId)
    for (const style of theme.styles) {
      installedPacks.add(style)
      packStyles.push({ style, packId: theme.packId })
    }
    for (const variant of theme.variants ?? []) {
      const info: InstalledThemeVariantInfo = {
        ...variant,
        packId: theme.packId,
        packName: theme.name,
        packDescription: theme.description,
        preview: theme.preview
      }
      for (const key of [variant.id, variant.skinId]) {
        installedPacks.add(key)
        installedThemeVariantMap.set(key, info)
        packStyles.push({ style: key, packId: theme.packId })
      }
      skinEntries.push({
        styles: [variant.id, variant.skinId],
        skin: {
          id: variant.skinId,
          appearance: variant.appearance,
          portrait: variant.portrait,
          accent: variant.accent
        }
      })
      if (!seenVariants.has(variant.id)) {
        seenVariants.add(variant.id)
        installedThemeVariantList.push(info)
      }
    }
  }
  setInstalledThemePackStyles(packStyles)
  setInstalledVisualSkins(skinEntries)

  for (const theme of themes ?? []) {
    for (const variant of theme.variants ?? []) {
      const style = variant.id as MascotStyle
      if (
        themePackForStyle(style) === theme.packId &&
        getVisualSkin(style)?.id === variant.skinId
      ) {
        const images = new Map<string, string>()
        for (const [key, file] of Object.entries(variant.cssImages ?? {})) {
          if (key.startsWith('--market-skin-')) {
            images.set(key, marketFileUrl('theme', theme.packId, file))
          }
        }
        if (images.size) skinImages.set(variant.skinId, images)
      }
      const scene = (variant as ThemePackVariant).scene
      if (scene && themePackForStyle(style) === theme.packId) {
        installedScenes.set(variant.id, scene)
      }
    }
  }
  const root = document.documentElement
  for (const property of installedThemeImages.keys()) root.style.removeProperty(property)
  installedThemeImages.clear()
  for (const theme of themes ?? []) {
    for (const [property, file] of Object.entries(theme.cssImages ?? {})) {
      if (property.startsWith('--market-skin-')) continue
      const url = marketFileUrl('theme', theme.packId, file)
      root.style.setProperty(property, `url("${url}")`)
      installedThemeImages.set(property, url)
    }
  }
  applySkinImages(root)
  installRevision.value += 1
}

/** Metadata for a style declared by an installed theme pack. */
export function installedThemeVariant(
  style: MascotStyle | null | undefined
): InstalledThemeVariantInfo | undefined {
  void installRevision.value
  return style ? installedThemeVariantMap.get(style) : undefined
}

/** All variants provided by installed theme packs, in stable catalog order. */
export function installedThemeVariants(): InstalledThemeVariantInfo[] {
  void installRevision.value
  return installedThemeVariantList
}

export function activeThemeScene(settings: VisualSkinSettings | null | undefined) {
  void installRevision.value
  if (!settings?.mascotUnlocked || settings.customSkinId) return
  const packId = themePackForStyle(settings.mascotStyle)
  const scene = installedScenes.get(settings.mascotStyle)
  if (packId && scene) return { packId, scene }
}

export function scenePreferences(scene: ThemeScene, saved?: ScenePreferences[string]) {
  const selected = scene.items.find((item) => item.id === saved?.selected)?.id ?? scene.defaultId
  return {
    selected,
    visible: saved?.visible ?? true,
    size: saved?.size ?? 100,
    intensity: saved?.intensity ?? (scene.festival || scene.mural ? 100 : 90),
    ...(scene.mural ? { mural: saved?.mural ?? {} } : {}),
    ...(scene.festival ? { festival: festivalPreferences(scene.festival, saved?.festival) } : {}),
    texture: saved?.texture ?? true
  }
}

export function installedThemeImage(property: string): string | undefined {
  void installRevision.value
  return installedThemeImages.get(property)
}

export function themeAssetsReady(): boolean {
  return installCatalogReady
}

export function selectedThemePackMissing(
  settings: { mascotStyle: MascotStyle } | null | undefined
): boolean {
  if (!settings || !themeAssetsReady() || settings.mascotStyle === 'none') return false
  return !themePackInstalled(settings.mascotStyle)
}

export function themePackInstalled(style: MascotStyle | null | undefined): boolean {
  if (!installCatalogReady) return true
  const pack = themePackForStyle(style)
  if (!pack) return false
  return installedPacks.has(pack) || installedPacks.has(style ?? '')
}

export function setInstalledPetIds(ids: readonly string[]): void {
  installedPets.clear()
  for (const id of ids) installedPets.add(id)
  installRevision.value += 1
}

export function themeCardPreview(
  style: MascotStyle,
  image: string | null,
  failed = false
): 'empty' | 'image' | 'scene' | 'missing' {
  if (!image) return 'empty'
  if (!themePackInstalled(style)) return 'missing'
  // The scene has its own independent thumbnails and preview.
  if (failed) return installedScenes.has(style) ? 'empty' : 'missing'
  return installedScenes.has(style) ? 'scene' : 'image'
}

export function petPackInstalled(id: string | null | undefined): boolean {
  if (!installCatalogReady || !id) return !installCatalogReady
  return installedPets.has(id)
}

export const STARSHIP_COCKPIT_SKIN = 'starship-cockpit'

export interface VisualSkinSettings {
  mascotStyle: MascotStyle
  mascotUnlocked: boolean
  customSkinId?: string | null
}

const CUSTOM_TOKEN_PROPERTIES: Record<CustomSkinTokenKey, string> = {
  window: '--bg-window',
  titlebar: '--bg-titlebar',
  sidebar: '--bg-sidebar',
  workspace: '--bg-workspace',
  surface: '--bg-surface',
  surfaceRaised: '--bg-surface-raised',
  hover: '--bg-hover',
  selected: '--bg-selected',
  textPrimary: '--text-primary',
  textSecondary: '--text-secondary',
  textTertiary: '--text-tertiary',
  accent: '--accent',
  accentHover: '--accent-hover',
  accentActive: '--accent-active',
  accentBorder: '--accent-border',
  borderSubtle: '--border-subtle',
  borderDefault: '--border-default',
  borderStrong: '--border-strong',
  controlBackground: '--control-bg',
  controlBorder: '--control-border',
  controlBorderHover: '--control-border-hover'
}

export function getActiveVisualSkin(
  settings: VisualSkinSettings | null | undefined
): VisualSkin | undefined {
  if (!settings?.mascotUnlocked) return undefined
  const custom = getCustomVisualSkin(settings.customSkinId)
  if (custom) return custom
  if (!themePackInstalled(settings.mascotStyle)) return undefined
  return getVisualSkin(settings.mascotStyle)
}

export function isStarshipCockpitActive(settings: VisualSkinSettings | null | undefined): boolean {
  return Boolean(
    settings?.mascotUnlocked &&
    resolveMascotStyle(settings.mascotStyle) === STARSHIP_COCKPIT_MASCOT_STYLE
  )
}

export function applyVisualSkin(settings: VisualSkinSettings | null | undefined): void {
  const root = document.documentElement
  const skin = getActiveVisualSkin(settings)
  clearCustomSkinProperties(root)
  if (skin) {
    root.dataset.visualSkin = skin.id
    applySkinImages(root)
    root.dataset.portraitSkin = String(skin.portrait)
    root.dataset.theme = skin.appearance
    root.dataset.appearance = skin.appearance
    root.style.colorScheme = skin.appearance
    if (skin.accent) root.style.setProperty('--accent', skin.accent)
    else root.style.removeProperty('--accent')
    if (skin.custom) {
      root.dataset.customSkin = 'true'
      for (const [key, value] of Object.entries(skin.custom.tokens)) {
        const property = CUSTOM_TOKEN_PROPERTIES[key as CustomSkinTokenKey]
        if (property && value) root.style.setProperty(property, value)
      }
      if (skin.custom.wallpaperDataUrl) {
        const wallpaper = `url("${skin.custom.wallpaperDataUrl}")`
        root.style.setProperty('--custom-skin-wallpaper', wallpaper)
        root.style.setProperty('--portrait-scene-image', wallpaper)
      }
    }
    return
  }

  delete root.dataset.visualSkin
  applySkinImages(root)
  delete root.dataset.portraitSkin
  root.style.removeProperty('--accent')
}

function clearCustomSkinProperties(root: HTMLElement): void {
  delete root.dataset.customSkin
  root.style.removeProperty('--custom-skin-wallpaper')
  root.style.removeProperty('--portrait-scene-image')
  for (const property of Object.values(CUSTOM_TOKEN_PROPERTIES)) root.style.removeProperty(property)
}
