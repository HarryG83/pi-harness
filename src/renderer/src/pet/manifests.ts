import type { MascotStyle } from '@shared/constants/mascot'
import { PET_STATES, type PetManifest, type PetState } from '@shared/pet/types'
import { singleFrameAnimation } from '@shared/pet/animations'
import { marketFileUrl } from '@shared/market/urls'
import { installRevision, installedThemeVariant } from '@renderer/utils/visual-skin'

import { PET_MANIFESTS, PET_THEME_ORDER } from '@renderer/pet/manifests-data'

export { PET_MANIFESTS, PET_THEME_ORDER }

function dynamicAnimations(): PetManifest['animations'] {
  return Object.fromEntries(
    PET_STATES.map((state: PetState) => [state, singleFrameAnimation(state)])
  )
}

function dynamicManifest(style: MascotStyle): PetManifest | null {
  const variant = installedThemeVariant(style)
  if (!variant?.portraitAsset) return null
  return {
    id: style,
    name: variant.name ?? style,
    sprite: marketFileUrl('theme', variant.packId, variant.portraitAsset),
    frameWidth: variant.frameWidth ?? 1024,
    frameHeight: variant.frameHeight ?? 1536,
    columns: 1,
    rows: 1,
    accent: variant.accent ?? '#5b8def',
    priority: true,
    animations: dynamicAnimations()
  }
}

export function getPetManifest(style: MascotStyle): PetManifest | null {
  if (style === 'none') return null
  void installRevision.value
  return PET_MANIFESTS[style] ?? dynamicManifest(style)
}
