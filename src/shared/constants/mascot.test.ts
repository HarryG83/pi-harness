import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MASCOT_STYLE,
  MASCOT_STYLES,
  MASCOT_UNLOCK_ANSWER,
  isMascotUnlockAnswer,
  normalizeMascotStyle,
  resolveMascotStyle
} from './mascot'

describe('mascot styles', () => {
  it('defaults to no mascot', () => {
    expect(DEFAULT_MASCOT_STYLE).toBe('none')
    expect(normalizeMascotStyle(undefined)).toBe('none')
    expect(normalizeMascotStyle('1bad')).toBe('none')
    expect(normalizeMascotStyle('has-dash')).toBe('none')
    expect(normalizeMascotStyle('x'.repeat(65))).toBe('none')
    expect(normalizeMascotStyle('wallpaperEngine')).toBe('ropeDeepseek')
  })

  it('accepts installed theme pack variant ids', () => {
    expect(normalizeMascotStyle('sakuraDream')).toBe('sakuraDream')
  })

  it('accepts every supported style', () => {
    for (const style of MASCOT_STYLES) expect(normalizeMascotStyle(style)).toBe(style)
  })

  it('keeps every style visually independent', () => {
    for (const style of MASCOT_STYLES) expect(resolveMascotStyle(style)).toBe(style)
  })

  it('accepts only the 1 KiB byte-count answer', () => {
    expect(MASCOT_UNLOCK_ANSWER).toBe('1024')
    expect(isMascotUnlockAnswer('1024')).toBe(true)
    expect(isMascotUnlockAnswer(' 1024 ')).toBe(true)
    expect(isMascotUnlockAnswer('1000')).toBe(false)
    expect(isMascotUnlockAnswer(1024)).toBe(false)
  })
})
