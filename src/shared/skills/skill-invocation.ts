export interface ParsedSkillInvocation {
  name: string
  prompt: string
}

/** One skill call inside a prompt that may reference several skills. */
export interface ParsedSkillReference {
  name: string
  /** Offset of the leading `/skill:` in the source text. */
  start: number
  /** Offset just past the skill name. */
  end: number
}

const SKILL_NAME = '[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}'
/** `/skill:name` is only a call at a token boundary, so paths and URLs stay text. */
const SKILL_REFERENCE = new RegExp(`(^|[\\s([{>])/skill:(${SKILL_NAME})`, 'g')

/**
 * List every `/skill:name` call in a prompt, in order.
 *
 * Pi only expands a `/skill:` prefix at the very start of a prompt, so the
 * harness expands the remaining calls itself. See `expandSkillReferences`.
 */
export function parseSkillReferences(text: string): ParsedSkillReference[] {
  const references: ParsedSkillReference[] = []
  for (const match of text.matchAll(SKILL_REFERENCE)) {
    const start = (match.index ?? 0) + match[1].length
    references.push({
      name: match[2],
      start,
      end: start + '/skill:'.length + match[2].length
    })
  }
  return references
}

/** Every skill a prompt calls, de-duplicated, in call order. */
export function skillReferenceNames(text: string): string[] {
  return [...new Set(parseSkillReferences(text).map((reference) => reference.name))]
}

export interface ExpandSkillReferencesOptions {
  /** Skill body to inline, keyed by skill name. */
  render: (name: string) => string | null
}

/**
 * Rewrite every `/skill:name` call into the block Pi expands it to, so a prompt
 * that calls several skills reaches the model as several skills.
 *
 * Pi expands only a `/skill:` prefix at the very start of a prompt and treats
 * everything after the name as that skill's arguments. A second call would
 * therefore arrive as argument text of the first skill instead of invoking it.
 *
 * Each call owns the wording between it and the next call, which is written
 * directly after its own block:
 *
 *     /skill:a one /skill:b two
 *     -> <skill a>one</skill> <skill b>two</skill>
 *
 * The leading call keeps Pi's native `<block> space args` form so a single-skill
 * prompt reaches the model exactly as it did before.
 */
export function expandSkillReferences(
  text: string,
  { render }: ExpandSkillReferencesOptions
): string {
  const references = parseSkillReferences(text)
  if (references.length < 2) return text
  // Nothing to inline: hand the prompt over untouched so Pi reports each call.
  if (references.every((reference) => render(reference.name) === null)) return text
  const pieces: string[] = []
  // Wording before the first call is not owned by any skill.
  const first = references[0]!
  const leading = text.slice(0, first.start).trim()
  if (leading) pieces.push(leading)
  for (const [index, reference] of references.entries()) {
    const body = render(reference.name)
    // An unknown or unreadable skill keeps its call so Pi can report it.
    if (body === null) {
      pieces.push(text.slice(reference.start, reference.end))
      const next = references[index + 1]
      const tail = text.slice(reference.end, next?.start ?? text.length).trim()
      if (tail) pieces.push(tail)
      continue
    }
    // A skill owns everything up to the next call.
    const owned = text.slice(reference.end, references[index + 1]?.start ?? text.length).trim()
    if (index === 0) {
      // Native form: a call with no arguments expands to its own shape.
      pieces.push(owned ? `${body} ${owned}` : body)
    } else {
      pieces.push(owned ? `${body}\n\n${owned}` : body)
    }
  }
  return pieces.join('\n\n')
}

export function parseSkillInvocation(text: string): ParsedSkillInvocation | null {
  const native = text.match(/^\/skill:([a-zA-Z0-9._-]+)(?:\s+([\s\S]*))?$/)
  if (native) return { name: native[1], prompt: native[2]?.trim() ?? '' }

  const expanded = text.match(
    /^<skill name="([^"]+)" location="[^"]+">\n[\s\S]*?\n<\/skill>(?:\n\n([\s\S]+))?$/
  )
  if (!expanded) return null
  return { name: expanded[1], prompt: expanded[2]?.trim() ?? '' }
}

export function formatSkillInvocationSummary(text: string): string {
  const invocation = parseSkillInvocation(text)
  if (!invocation) return text
  return invocation.prompt ? `@${invocation.name} ${invocation.prompt}` : `@${invocation.name}`
}

/** A run of user-visible message text: plain wording, or one skill mention. */
export type SkillMessagePart =
  | { kind: 'text'; text: string }
  | { kind: 'skill'; name: string }

const EXPANDED_BLOCK_SOURCE = '<skill name="(?<block>[^"]+)" location="[^"]+">\\n[\\s\\S]*?\\n<\\/skill>'
const NATIVE_REFERENCE_SOURCE = `(?<lead>^|[\\s([{>])/skill:(?<native>${SKILL_NAME})`

/**
 * Split a persisted user message into the parts it was typed as.
 *
 * Pi rewrites a prompt into `<skill>` blocks before it is saved, so a message
 * that called several skills loses its original shape on disk. Replaying the
 * blocks and the remaining `/skill:name` calls in order restores the text around
 * each call, which lets the transcript show `@skill` inline exactly where the
 * user put it instead of lifting every mention above the message.
 */
export function splitSkillMessage(text: string): SkillMessagePart[] {
  const parts: SkillMessagePart[] = []
  // One pass over both notations, so their original order is preserved.
  const pattern = new RegExp(`${EXPANDED_BLOCK_SOURCE}|${NATIVE_REFERENCE_SOURCE}`, 'g')
  let cursor = 0
  for (const match of text.matchAll(pattern)) {
    const groups = match.groups ?? {}
    const at = match.index ?? 0
    const block = groups.block
    const native = groups.native
    // Keep the word-boundary character in the text, not in the skill mention.
    const separator = at + (groups.lead?.length ?? 0)
    if (separator > cursor) parts.push({ kind: 'text', text: text.slice(cursor, separator) })
    if (block !== undefined) {
      parts.push({ kind: 'skill', name: block })
      cursor = at + match[0].length
    } else {
      parts.push({ kind: 'skill', name: native! })
      cursor = separator + '/skill:'.length + native!.length
    }
  }
  if (cursor < text.length) parts.push({ kind: 'text', text: text.slice(cursor) })
  return parts
}

/**
 * Fold a prompt down to one line in the notation the user typed it in.
 *
 * Pi rewrites a `/skill:name` prompt into the skill's expanded block before it
 * is read back, so the same prompt has two spellings: the one the composer
 * sent and the one the transcript (or a session snapshot) holds. Folding both
 * sides lets the two be recognised as one prompt instead of being shown twice.
 */
export function promptIdentityText(text: string): string {
  const pattern = new RegExp(EXPANDED_BLOCK_SOURCE, 'g')
  let folded = ''
  let cursor = 0
  let sawBlock = false
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0
    sawBlock = true
    folded += `${text.slice(cursor, at)}/skill:${match.groups?.block ?? ''}`
    cursor = at + match[0].length
  }
  folded += text.slice(cursor)
  // Ordinary prompts keep their exact text; only a skill prompt, whose block and
  // wording are separated by blank lines, compares on collapsed whitespace.
  if (!sawBlock && !folded.includes('/skill:')) return folded
  return folded.replace(/\s+/g, ' ').trim()
}
