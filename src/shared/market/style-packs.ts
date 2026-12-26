import type { MascotStyle } from '@shared/constants/mascot'

export const SPRING_THEME_PACKS = {
  springOfTheGoat: 'spring-of-the-goat',
  snowySpringFestival: 'snowy-spring-festival'
} as const
export type SpringThemeStyle = keyof typeof SPRING_THEME_PACKS

/** Existing mascot style ids stay stable. The value is the theme pack id, not the npm name. */
export const THEME_PACK_BY_STYLE: Partial<Record<MascotStyle, string>> = {
  maidWhite: 'maid-white',
  office: 'office',
  starshipCockpit: 'starship',
  noirScholar: 'noir-scholar',
  moonlitMaid: 'moonlit-maid',
  mingSnow: 'ming-snow',
  zhangJuzhengSnow: 'zhang-juzheng',
  mingMoon: 'ming-moon',
  ropeWhale: 'deepseek',
  ropePhoebe: 'phoebe',
  ropeClaude: 'claude',
  ropeDeepseek: 'deepseek',
  deepseekPoster: 'deepseek',
  deepseekDream: 'deepseek',
  ropeGemini: 'gemini',
  ropeGpt: 'gpt',
  ropeGlm: 'glm',
  ropeGrok: 'grok',
  ropeKimi: 'kimi',
  ropeQwen: 'qwen',
  christmasSnowman: 'christmas',
  forgedDark: 'azeroth-expedition',
  mingYongleSunset: 'ming-yongle-sunset',
  xpClassic: 'xp-classic',
  mistyJiangnan: 'misty-jiangnan',
  rainyRetreat: 'rainy-retreat',
  summerKonbini: 'summer-konbini',
  viceCitySunset: 'vice-city-sunset',
  wuxiaWanderingSwordsman: 'wuxia-wandering-swordsman',
  xuXiakeWandering: 'xu-xiake-wandering',
  paperBirds: 'paper-birds',
  ...SPRING_THEME_PACKS
}

const installedPackByStyle = new Map<string, string>()

/** Registers style ids from installed theme manifests so new packs resolve without a build. */
export function setInstalledThemePackStyles(
  entries: ReadonlyArray<{ style: string; packId: string }>
): void {
  installedPackByStyle.clear()
  for (const entry of entries) installedPackByStyle.set(entry.style, entry.packId)
}

export function themePackForStyle(style: MascotStyle | null | undefined): string | null {
  if (!style) return null
  return THEME_PACK_BY_STYLE[style] ?? installedPackByStyle.get(style) ?? null
}

export const STARTUP_STYLES = new Set<MascotStyle>([
  'ropeWhale',
  'ropeDeepseek',
  'deepseekPoster',
  'deepseekDream',
  'ropeClaude',
  'ropeGemini',
  'ropeGpt',
  'ropeGlm',
  'ropeGrok',
  'ropeKimi',
  'ropeQwen'
])
