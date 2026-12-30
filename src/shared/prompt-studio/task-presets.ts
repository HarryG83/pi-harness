/**
 * Prompt Studio — fixed task templates.
 *
 * A task can carry its own request text instead of waiting for the user to
 * describe the shot. The character turnaround sheet has two variants:
 *
 * - `character-sheet` — the attached reference images are the only design
 *   source; the whole request is the fixed sheet layout and the description
 *   box is read-only.
 * - `character-sheet-text` — the fixed sheet layout is a read-only first part,
 *   and the user's own character text is the second part, the only design
 *   source. The description box is split into two parts.
 */

import type { PromptStudioTask } from './types'

/** Longest request text of one part; matches the description ceiling of the IPC schema. */
export const MAX_PROMPT_STUDIO_DESCRIPTION = 4_000

/** The sheet layout shared by both turnaround tasks. */
export const CHARACTER_SHEET_LAYOUT =
  '生成一张专业级角色三视图设定参考图。画面采用规范的设计稿排版，整体分为上下两大区域：下侧为角色无头全身三视图（锁骨处水平干净截断，无头部/头发，完整展示服装、身形、鞋履，站姿端正），按正面、侧面、背面依次完整呈现；上侧为角色正面和侧面面部特写。\n' +
  '面部特写需严格保持角色的五官特征、发型结构、无头全身三视图需严格保持角色的服装款式、配饰与整体气质完全一致，不得擅自改动或再设计。要求超写实质感，电影感柔和光影，细节清晰，高精度建模参考风格，纯白背景，画面干净无杂物，构图平衡，信息排版专业规范，适合作为角色设定集与美术参考图。\n' +
  '负面要求：不要更改角色设定，不要添加无关道具或背景，不要夸张动作，不要艺术化滤镜，不要低清、模糊、变形、透视错误、肢体错位、重复五官或多余人物。'

const REFERENCE_SHEET = `将上传的角色参考图作为唯一设定依据，${CHARACTER_SHEET_LAYOUT}`
const TEXT_SHEET_PREFIX = `根据下面用户输入的角色设定文本作为唯一设定依据，${CHARACTER_SHEET_LAYOUT}`

const TASK_PRESETS: Partial<Record<PromptStudioTask, string>> = {
  'character-sheet': REFERENCE_SHEET,
  'character-sheet-text': TEXT_SHEET_PREFIX
}

/** The fixed request text of a task, or '' when the user writes the description. */
export function promptTaskPreset(task: PromptStudioTask | ''): string {
  return task ? (TASK_PRESETS[task] ?? '') : ''
}

/**
 * A task whose fixed text is only the first part: the user types the character
 * text below it, and the description box stays editable.
 */
export function promptTaskHasTextPart(task: PromptStudioTask | ''): boolean {
  return task === 'character-sheet-text'
}

/** True when the whole description is the fixed template and may not be edited. */
export function promptTaskLocksDescription(task: PromptStudioTask | ''): boolean {
  return promptTaskPreset(task) !== '' && !promptTaskHasTextPart(task)
}

/**
 * The full request text sent to the writer model: the fixed template, plus the
 * user's own text under its heading when the task has one. Empty when the task
 * needs a text part and the user has not typed one yet — nothing is sent then.
 */
export function promptTaskRequestText(task: PromptStudioTask | '', userText: string): string {
  const preset = promptTaskPreset(task)
  const text = userText.trim()
  if (!preset) return text
  if (!promptTaskHasTextPart(task)) return preset
  if (!text) return ''
  return `${preset}\n\n【用户输入】\n${text}`
}
