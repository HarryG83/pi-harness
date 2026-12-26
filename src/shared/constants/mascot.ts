export const MASCOT_STYLES = [
  'none',
  'maidWhite',
  'office',
  'starshipCockpit',
  'noirScholar',
  'moonlitMaid',
  'mingSnow',
  'zhangJuzhengSnow',
  'mingMoon',
  'ropeWhale',
  'ropePhoebe',
  'ropeClaude',
  'ropeDeepseek',
  'deepseekPoster',
  'deepseekDream',
  'ropeGemini',
  'ropeGpt',
  'ropeGlm',
  'ropeGrok',
  'ropeKimi',
  'ropeQwen',
  'christmasSnowman',
  'forgedDark',
  'mingYongleSunset',
  'xpClassic',
  'mistyJiangnan',
  'rainyRetreat',
  'summerKonbini',
  'viceCitySunset',
  'wuxiaWanderingSwordsman',
  'xuXiakeWandering',
  'paperBirds',
  'springOfTheGoat',
  'snowySpringFestival'
] as const

export type KnownMascotStyle = (typeof MASCOT_STYLES)[number]
/** Scene styles registered without a pet or startup animation. */
export type SceneOnlyStyle =
  | 'forgedDark'
  | 'mingYongleSunset'
  | 'xpClassic'
  | 'mistyJiangnan'
  | 'rainyRetreat'
  | 'summerKonbini'
  | 'viceCitySunset'
  | 'wuxiaWanderingSwordsman'
  | 'xuXiakeWandering'
  | 'paperBirds'
  | 'springOfTheGoat'
  | 'snowySpringFestival'
/** Installed theme packs may declare their own variant ids using this pattern. */
export const MASCOT_STYLE_ID_PATTERN = /^[A-Za-z][A-Za-z0-9]{0,63}$/
export type MascotStyle = KnownMascotStyle | (string & {})

export const DEFAULT_MASCOT_STYLE: MascotStyle = 'none'
export const STARSHIP_COCKPIT_MASCOT_STYLE: MascotStyle = 'starshipCockpit'
export const CHRISTMAS_MASCOT_STYLE: MascotStyle = 'christmasSnowman'

export function resolveMascotStyle(style: MascotStyle): MascotStyle {
  return style
}
export const MASCOT_UNLOCK_ANSWER = '1024'

export function isMascotStyleValue(value: unknown): value is MascotStyle {
  return typeof value === 'string' && MASCOT_STYLE_ID_PATTERN.test(value)
}

export function normalizeMascotStyle(value: unknown): MascotStyle {
  if (value === 'wallpaperEngine') return 'ropeDeepseek'
  return isMascotStyleValue(value) ? value : DEFAULT_MASCOT_STYLE
}

export function isMascotUnlockAnswer(value: unknown): boolean {
  return typeof value === 'string' && value.trim() === MASCOT_UNLOCK_ANSWER
}
