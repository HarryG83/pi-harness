/**
 * A conversation the composer points the agent at. The reference travels in the
 * prompt as the chat title plus the path of Pi's JSONL session log, so the agent
 * can read that log itself instead of loading the whole transcript up front.
 *
 * A reference stays where it was picked: the draft keeps `#Title` inline and the
 * wording after a mention belongs to that chat until the next mention starts.
 */
export interface ChatReference {
  id: string
  title: string
  path: string
}

/** Titles arrive from a session name or its first message, so they may wrap. */
export function chatReferenceTitle(reference: ChatReference): string {
  return reference.title.replace(/\s+/g, ' ').trim()
}

/** The mention the draft keeps in its text, e.g. `#Parser design`. */
export function chatReferenceToken(reference: ChatReference): string {
  return `#${chatReferenceTitle(reference)}`
}

export function chatReferencePrompt(reference: ChatReference): string {
  return [
    `Referenced chat: ${chatReferenceTitle(reference)}`,
    `Session log: ${reference.path}`
  ].join('\n')
}

export interface ChatReferenceMention {
  start: number
  end: number
  reference: ChatReference
}

const WORD = /[\p{L}\p{N}_]/u

/**
 * Every known chat mentioned in a draft, in the order it appears.
 *
 * Only the references the draft actually names count: deleting a `#Title` from
 * the text drops that chat from the prompt instead of leaving a stale chip.
 */
export function findChatReferenceMentions(
  text: string,
  references: readonly ChatReference[]
): ChatReferenceMention[] {
  const tokens = references
    .map((reference) => ({ reference, token: chatReferenceToken(reference) }))
    .filter(({ token }) => token.length > 1)
    // A longer title wins so `#Design the parser` is not read as `#Design`.
    .sort((a, b) => b.token.length - a.token.length)
  if (!tokens.length) return []
  const mentions: ChatReferenceMention[] = []
  let index = 0
  while (index < text.length) {
    const match = tokens.find(({ token }) => text.startsWith(token, index))
    // A mention ends the moment a longer word continues: `#Designs` is not `#Design`.
    if (!match || WORD.test(text[index + match.token.length] ?? '')) {
      index += 1
      continue
    }
    mentions.push({
      start: index,
      end: index + match.token.length,
      reference: match.reference
    })
    index += match.token.length
  }
  return mentions
}

/** The chats a draft still names, de-duplicated, in mention order. */
export function activeChatReferences(
  text: string,
  references: readonly ChatReference[]
): ChatReference[] {
  const active: ChatReference[] = []
  for (const mention of findChatReferenceMentions(text, references)) {
    if (!active.some((reference) => reference.id === mention.reference.id)) {
      active.push(mention.reference)
    }
  }
  return active
}

/**
 * Rewrite every `#Title` mention into the chat's reference block.
 *
 * Each mention owns the wording between it and the next one, which is written
 * directly after its own block, so the agent reads the text as an instruction
 * about the chat named right above it:
 *
 *     #Parser design keep the tokens / #Review check them
 *     -> Referenced chat: Parser design
 *        Session log: /sessions/parser.jsonl
 *
 *        keep the tokens
 *
 *        Referenced chat: Review
 *        Session log: /sessions/review.jsonl
 *
 *        check them
 */
export function expandChatReferences(
  text: string,
  references: readonly ChatReference[]
): string {
  const mentions = findChatReferenceMentions(text, references)
  if (!mentions.length) return text
  const pieces: string[] = []
  // Wording before the first mention is not owned by any chat.
  const leading = text.slice(0, mentions[0]!.start).trim()
  if (leading) pieces.push(leading)
  for (const [index, mention] of mentions.entries()) {
    const owned = text.slice(mention.end, mentions[index + 1]?.start ?? text.length).trim()
    const block = chatReferencePrompt(mention.reference)
    pieces.push(owned ? `${block}\n\n${owned}` : block)
  }
  return pieces.join('\n\n')
}

/** A run of persisted prompt text: plain wording, or one referenced chat. */
export type ChatReferenceMessagePart =
  | { kind: 'text'; text: string }
  | { kind: 'reference'; title: string; path: string }

const MESSAGE_REFERENCE = /Referenced chat: ([^\n]+)\nSession log: ([^\n]+)/g

/**
 * Split a persisted user message back into what it was typed as.
 *
 * The harness sends a reference as its own block, and Pi saves the prompt as it
 * was sent, so replaying the blocks restores `#Title` exactly where the user put
 * it instead of lifting every reference above the message and showing the log
 * path in the transcript.
 */
export function splitChatReferenceMessage(text: string): ChatReferenceMessagePart[] {
  const parts: ChatReferenceMessagePart[] = []
  let cursor = 0
  for (const match of text.matchAll(MESSAGE_REFERENCE)) {
    const at = match.index ?? 0
    if (at > cursor) parts.push({ kind: 'text', text: text.slice(cursor, at) })
    parts.push({ kind: 'reference', title: match[1]!.trim(), path: match[2]!.trim() })
    cursor = at + match[0].length
  }
  if (cursor < text.length) parts.push({ kind: 'text', text: text.slice(cursor) })
  return parts
}
