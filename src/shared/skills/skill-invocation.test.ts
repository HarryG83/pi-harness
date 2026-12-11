import { describe, expect, it } from 'vitest'
import {
  expandSkillReferences,
  parseSkillReferences,
  promptIdentityText,
  skillReferenceNames
} from '@shared/skills/skill-invocation'

describe('multi-skill invocation helpers', () => {
  it('lists every skill call in order', () => {
    expect(skillReferenceNames('/skill:a /skill:b /skill:c fix it')).toEqual(['a', 'b', 'c'])
    expect(skillReferenceNames('/skill:a review')).toEqual(['a'])
  })

  it('de-duplicates repeated calls but keeps call order', () => {
    expect(skillReferenceNames('/skill:b /skill:a /skill:b')).toEqual(['b', 'a'])
  })

  it('ignores paths and URLs that only look like a skill call', () => {
    expect(parseSkillReferences('see /docs/skill:x here')).toEqual([])
    expect(parseSkillReferences('https://example.com/skill:y')).toEqual([])
    expect(parseSkillReferences('a/skill:z')).toEqual([])
  })

  it('finds a later call at the start of a following word boundary', () => {
    expect(skillReferenceNames('first line\n/skill:a task')).toEqual(['a'])
    expect(skillReferenceNames('(/skill:a)')).toEqual(['a'])
  })

  it('leaves a single-skill prompt untouched for Pi to expand', () => {
    const render = () => 'BODY'
    expect(expandSkillReferences('/skill:a fix it', { render })).toBe('/skill:a fix it')
    expect(expandSkillReferences('plain text', { render })).toBe('plain text')
  })

  it('gives each skill the wording that follows it up to the next call', () => {
    const render = (name: string) => `<${name}/>`
    // "one" belongs to `a`, "two" belongs to `b`.
    expect(expandSkillReferences('/skill:a one /skill:b two', { render })).toBe(
      '<a/> one\n\n<b/>\n\ntwo'
    )
  })

  it('expands back-to-back calls without inventing arguments', () => {
    const render = (name: string) => `<${name}/>`
    expect(expandSkillReferences('/skill:a /skill:b', { render })).toBe('<a/>\n\n<b/>')
  })

  it('keeps a call as typed when the skill cannot be rendered', () => {
    // `a` cannot render, so its call and its wording stay exactly as typed.
    const render = (name: string) => (name === 'b' ? 'BODY_B' : null)
    expect(expandSkillReferences('/skill:a /skill:b keep', { render })).toBe(
      '/skill:a\n\nBODY_B\n\nkeep'
    )
    expect(expandSkillReferences('/skill:a /skill:missing keep', { render })).toBe(
      '/skill:a /skill:missing keep'
    )
  })

  it('splits wording across three skills in order', () => {
    const render = (name: string) => `<${name}/>`
    expect(expandSkillReferences('/skill:a do /skill:b and /skill:c now', { render })).toBe(
      '<a/> do\n\n<b/>\n\nand\n\n<c/>\n\nnow'
    )
  })
})

describe('prompt identity', () => {
  const block = (name: string) =>
    `<skill name="${name}" location="C:\\skills\\${name}\\SKILL.md">\nReferences are relative to C:\\skills\\${name}.\n\nBody of ${name}.\n</skill>`

  it('reads the call and the block Pi expands it to as one prompt', () => {
    expect(promptIdentityText('/skill:browser-harness open the tab')).toBe(
      promptIdentityText(`${block('browser-harness')}\n\nopen the tab`)
    )
  })

  it('matches a call with no wording', () => {
    expect(promptIdentityText('/skill:review')).toBe(promptIdentityText(block('review')))
  })

  it('matches several skills typed in one prompt', () => {
    expect(promptIdentityText('/skill:a one /skill:b two')).toBe(
      promptIdentityText(`${block('a')} one\n\n${block('b')}\n\ntwo`)
    )
  })

  it('leaves an ordinary prompt exactly as typed', () => {
    expect(promptIdentityText('  keep\n\nmy   spacing ')).toBe('  keep\n\nmy   spacing ')
  })

  it('keeps prompts that differ in wording apart', () => {
    expect(promptIdentityText('/skill:a one')).not.toBe(promptIdentityText('/skill:a two'))
  })
})
