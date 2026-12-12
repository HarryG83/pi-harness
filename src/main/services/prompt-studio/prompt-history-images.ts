/**
 * Reference images of saved Prompt Studio history.
 *
 * The saved prompts themselves are a renderer-side list of results; their
 * reference-image bytes are not kept there. The bytes are files under the app's
 * user-data directory and `index.json` is the file index the renderer addresses
 * them through, by history entry id. Opening a saved prompt reads its images
 * back from here, so a reopened page shows the same references the prompt was
 * written from.
 *
 * The index is the only trusted source of file names: a request can never name
 * a path, so the cache cannot be used to read or overwrite anything else.
 */

import { promises as fs } from 'node:fs'
import path from 'node:path'
import {
  MAX_PROMPT_HISTORY,
  MAX_PROMPT_STUDIO_IMAGES,
  PROMPT_HISTORY_ENTRY_ID_PATTERN,
  type PromptStudioImage
} from '@shared/prompt-studio/types'

const SCHEMA_VERSION = 1
const DEFAULT_MAX_ENTRIES = MAX_PROMPT_HISTORY
/** Matches the IPC image limit: one stored image, decoded. */
const MAX_BYTES = 10 * 1024 * 1024

const EXTENSIONS: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp'
}

export interface PromptHistoryImageInput {
  entryId: string
  images: PromptStudioImage[]
}

interface IndexedFile {
  file: string
  mimeType: string
}

interface IndexEntry {
  files: IndexedFile[]
  createdAt: number
}

interface IndexFile {
  schemaVersion: 1
  entries: Record<string, IndexEntry>
}

const ENTRY_ID = PROMPT_HISTORY_ENTRY_ID_PATTERN

export class PromptHistoryImageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PromptHistoryImageError'
  }
}

export class PromptHistoryImageCache {
  /** Loaded index plus a serial queue, so two writes cannot interleave. */
  private index: IndexFile | null = null
  private queue: Promise<unknown> = Promise.resolve()
  /** Strictly increasing, so "newest wins" never depends on clock ties. */
  private lastCreatedAt = 0

  constructor(
    private readonly directory: string,
    private readonly maxEntries = DEFAULT_MAX_ENTRIES
  ) {}

  async init(): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 })
    await this.load()
  }

  /** Replaces the reference images of a saved prompt; an empty list clears them. */
  save(input: PromptHistoryImageInput): Promise<void> {
    return this.serialize(async () => {
      if (!ENTRY_ID.test(input.entryId)) throw new PromptHistoryImageError('Invalid history entry id')
      if (input.images.length > MAX_PROMPT_STUDIO_IMAGES) {
        throw new PromptHistoryImageError('Too many reference images')
      }
      const decoded = input.images.map((image) => {
        const extension = EXTENSIONS[image.mimeType]
        if (!extension) throw new PromptHistoryImageError('Unsupported image type')
        const bytes = Buffer.from(image.data, 'base64')
        if (!bytes.length) throw new PromptHistoryImageError('Empty image')
        if (bytes.length > MAX_BYTES) {
          throw new PromptHistoryImageError('Image is too large to cache')
        }
        return { bytes, extension, mimeType: image.mimeType }
      })

      const index = await this.load()
      const previous = index.entries[input.entryId]?.files ?? []
      await fs.mkdir(this.directory, { recursive: true, mode: 0o700 })
      const files: IndexedFile[] = []
      for (const [position, image] of decoded.entries()) {
        const file = `${input.entryId}-${position}${image.extension}`
        await fs.writeFile(path.join(this.directory, file), image.bytes, { mode: 0o600 })
        files.push({ file, mimeType: image.mimeType })
      }
      // Fewer images than before: the leftovers of the previous set must go.
      for (const stale of previous) {
        if (!files.some((file) => file.file === stale.file)) await this.removeFile(stale.file)
      }

      if (!files.length) {
        delete index.entries[input.entryId]
      } else {
        this.lastCreatedAt = Math.max(Date.now(), this.lastCreatedAt + 1)
        index.entries[input.entryId] = { files, createdAt: this.lastCreatedAt }
      }
      await this.prune(index)
      await this.persist(index)
    })
  }

  /** Reads a saved prompt's images back, in the order they were attached. */
  async read(entryId: string): Promise<PromptStudioImage[]> {
    if (!ENTRY_ID.test(entryId)) return []
    const index = await this.load()
    const entry = index.entries[entryId]
    if (!entry) return []
    const images: PromptStudioImage[] = []
    for (const file of entry.files) {
      const bytes = await fs.readFile(path.join(this.directory, file.file)).catch(() => null)
      if (!bytes) continue
      images.push({
        data: bytes.toString('base64'),
        mimeType: file.mimeType as PromptStudioImage['mimeType']
      })
    }
    return images
  }

  remove(entryId: string): Promise<void> {
    if (!ENTRY_ID.test(entryId)) return Promise.resolve()
    return this.serialize(async () => {
      const index = await this.load()
      const entry = index.entries[entryId]
      if (!entry) return
      for (const file of entry.files) await this.removeFile(file.file)
      delete index.entries[entryId]
      await this.persist(index)
    })
  }

  /** Drops every cached set, e.g. when the whole history is cleared. */
  clear(): Promise<void> {
    return this.serialize(async () => {
      const index = await this.load()
      for (const entry of Object.values(index.entries)) {
        for (const file of entry.files) await this.removeFile(file.file)
      }
      index.entries = {}
      await this.persist(index)
    })
  }

  private serialize<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run)
    this.queue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  private async load(): Promise<IndexFile> {
    if (this.index) return this.index
    const raw = await fs.readFile(path.join(this.directory, 'index.json'), 'utf8').catch(() => '')
    const parsed = parseIndex(raw)
    const entries: Record<string, IndexEntry> = {}
    for (const [entryId, entry] of Object.entries(parsed.entries ?? {})) {
      if (!ENTRY_ID.test(entryId) || !Array.isArray(entry?.files)) continue
      const files = entry.files.filter(
        (file): file is IndexedFile =>
          !!file &&
          typeof file.file === 'string' &&
          /^[0-9a-f-]{36}-\d+\.(?:png|jpg|webp)$/i.test(file.file) &&
          typeof file.mimeType === 'string' &&
          file.mimeType in EXTENSIONS
      )
      if (!files.length) continue
      entries[entryId] = { files, createdAt: Number(entry.createdAt) || 0 }
    }
    this.index = { schemaVersion: SCHEMA_VERSION, entries }
    this.lastCreatedAt = Object.values(entries).reduce(
      (latest, entry) => Math.max(latest, entry.createdAt),
      0
    )
    return this.index
  }

  /** Keeps the index bounded: the oldest prompts lose only their images. */
  private async prune(index: IndexFile): Promise<void> {
    const entries = Object.entries(index.entries).sort((a, b) => b[1].createdAt - a[1].createdAt)
    for (const [entryId, entry] of entries.slice(this.maxEntries)) {
      for (const file of entry.files) await this.removeFile(file.file)
      delete index.entries[entryId]
    }
  }

  private async removeFile(file: string): Promise<void> {
    await fs.rm(path.join(this.directory, file), { force: true }).catch(() => undefined)
  }

  private async persist(index: IndexFile): Promise<void> {
    const target = path.join(this.directory, 'index.json')
    const temporary = path.join(this.directory, `.index.${process.pid}.${Date.now()}.tmp`)
    await fs.writeFile(temporary, JSON.stringify(index, null, 2), { mode: 0o600 })
    await fs.rename(temporary, target)
  }
}

/** A corrupt index costs the reference images, never the saved prompts. */
function parseIndex(raw: string): Partial<IndexFile> {
  if (!raw) return {}
  try {
    return JSON.parse(raw) as Partial<IndexFile>
  } catch {
    return {}
  }
}
