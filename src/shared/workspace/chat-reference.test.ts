import { describe, expect, it } from 'vitest'
import {
  activeChatReferences,
  chatReferencePrompt,
  chatReferenceToken,
  expandChatReferences,
  findChatReferenceMentions,
  splitChatReferenceMessage,
  type ChatReference
} from './chat-reference'

const parser: ChatReference = {
  id: 'chat-1',
  title: 'Parser design',
  path: '/sessions/parser.jsonl'
}
const review: ChatReference = {
  id: 'chat-2',
  title: 'Review notes',
  path: '/sessions/review.jsonl'
}
const references = [parser, review]

describe('chat references', () => {
  it('keeps the mention the draft shows next to the block the prompt sends', () => {
    expect(chatReferenceToken(parser)).toBe('#Parser design')
    expect(chatReferencePrompt(parser)).toBe(
      'Referenced chat: Parser design\nSession log: /sessions/parser.jsonl'
    )
    // A session named from its first message may wrap; the mention cannot.
    expect(chatReferenceToken({ ...parser, title: ' Parser\n  design ' })).toBe('#Parser design')
  })

  it('finds every mention in the draft in the order it appears', () => {
    expect(findChatReferenceMentions('#Parser design keep this', references)).toEqual([
      { start: 0, end: 14, reference: parser }
    ])
    expect(findChatReferenceMentions('one #Parser design two #Review notes', references)).toEqual([
      { start: 4, end: 18, reference: parser },
      { start: 23, end: 36, reference: review }
    ])
    // A longer word is not a mention, and unknown chats stay plain text.
    expect(findChatReferenceMentions('#Parser designs', references)).toEqual([])
    expect(findChatReferenceMentions('#Someone else', references)).toEqual([])
    expect(findChatReferenceMentions('', references)).toEqual([])
    expect(findChatReferenceMentions('#Parser design', [])).toEqual([])
  })

  it('drops the chats a draft no longer mentions', () => {
    expect(activeChatReferences('#Parser design hi', references)).toEqual([parser])
    expect(activeChatReferences('#Parser design #Parser design', references)).toEqual([parser])
    expect(activeChatReferences('hi', references)).toEqual([])
  })

  it('gives each mention the wording up to the next mention', () => {
    expect(expandChatReferences('#Parser design keep the tokens', references)).toBe(
      [
        'Referenced chat: Parser design',
        'Session log: /sessions/parser.jsonl',
        '',
        'keep the tokens'
      ].join('\n')
    )
    expect(expandChatReferences('before #Parser design one #Review notes two', references)).toBe(
      [
        'before',
        '',
        'Referenced chat: Parser design',
        'Session log: /sessions/parser.jsonl',
        '',
        'one',
        '',
        'Referenced chat: Review notes',
        'Session log: /sessions/review.jsonl',
        '',
        'two'
      ].join('\n')
    )
    // Nothing to expand without a mention, so plain prompts stay untouched.
    expect(expandChatReferences('plain prompt', references)).toBe('plain prompt')
    expect(expandChatReferences('#Unknown chat', references)).toBe('#Unknown chat')
  })

  it('restores the inline mentions of a saved prompt', () => {
    const sent = expandChatReferences('before #Parser design one #Review notes two', references)
    expect(splitChatReferenceMessage(sent)).toEqual([
      { kind: 'text', text: 'before\n\n' },
      { kind: 'reference', title: 'Parser design', path: '/sessions/parser.jsonl' },
      { kind: 'text', text: '\n\none\n\n' },
      { kind: 'reference', title: 'Review notes', path: '/sessions/review.jsonl' },
      { kind: 'text', text: '\n\ntwo' }
    ])
    expect(splitChatReferenceMessage('plain prompt')).toEqual([
      { kind: 'text', text: 'plain prompt' }
    ])
    // A prompt saved before mentions stayed inline still reads as a reference.
    expect(splitChatReferenceMessage('hi\n\nReferenced chat: Parser design\nSession log: /s')).toEqual([
      { kind: 'text', text: 'hi\n\n' },
      { kind: 'reference', title: 'Parser design', path: '/s' }
    ])
  })
})
