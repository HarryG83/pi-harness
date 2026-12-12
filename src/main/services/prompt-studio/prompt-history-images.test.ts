import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PromptHistoryImageCache } from './prompt-history-images'

/**
 * Reference images of saved prompts live in a user-data cache: the bytes are
 * files and `index.json` is the only thing that names them. Nothing a caller
 * sends can escape that directory.
 */

const entryId = '11111111-1111-4111-8111-111111111111'
const otherId = '22222222-2222-4222-8222-222222222222'

const png = (data: string) => ({ data, mimeType: 'image/png' as const })

let directory = ''
let cache: PromptHistoryImageCache

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-prompt-history-images-'))
  cache = new PromptHistoryImageCache(directory, 2)
  await cache.init()
})

afterEach(async () => {
  await fs.rm(directory, { recursive: true, force: true })
})

describe('prompt history reference cache', () => {
  it('writes every image as a file and reads them back in attachment order', async () => {
    await cache.save({ entryId, images: [png('AAAA'), png('BBBB')] })

    await expect(cache.read(entryId)).resolves.toEqual([png('AAAA'), png('BBBB')])
    expect((await fs.readdir(directory)).sort()).toEqual([
      `${entryId}-0.png`,
      `${entryId}-1.png`,
      'index.json'
    ])
    const index = JSON.parse(await fs.readFile(path.join(directory, 'index.json'), 'utf8'))
    expect(index).toMatchObject({
      schemaVersion: 1,
      entries: {
        [entryId]: {
          files: [
            { file: `${entryId}-0.png`, mimeType: 'image/png' },
            { file: `${entryId}-1.png`, mimeType: 'image/png' }
          ]
        }
      }
    })
  })

  it('drops the files of a previous, larger set', async () => {
    await cache.save({ entryId, images: [png('AAAA'), png('BBBB')] })
    await cache.save({ entryId, images: [png('CCCC')] })

    await expect(cache.read(entryId)).resolves.toEqual([png('CCCC')])
    expect((await fs.readdir(directory)).sort()).toEqual([`${entryId}-0.png`, 'index.json'])
  })

  it('clears the images of one prompt when the list is empty', async () => {
    await cache.save({ entryId, images: [png('AAAA')] })
    await cache.save({ entryId, images: [] })

    await expect(cache.read(entryId)).resolves.toEqual([])
    expect(await fs.readdir(directory)).toEqual(['index.json'])
  })

  it('rejects anything that is not an indexed, bounded image', async () => {
    await expect(
      cache.save({ entryId: '../../etc/passwd', images: [png('AAAA')] })
    ).rejects.toThrow('Invalid history entry id')
    await expect(
      cache.save({
        entryId,
        images: [{ data: 'AAAA', mimeType: 'image/gif' as never }]
      })
    ).rejects.toThrow('Unsupported image type')
    await expect(cache.save({ entryId, images: [png('')] })).rejects.toThrow('Empty image')
    await expect(
      cache.save({ entryId, images: Array.from({ length: 7 }, (_, index) => png(`AAAA${index}`)) })
    ).rejects.toThrow('Too many reference images')
    // A rejected write leaves no index entry and no file behind.
    await expect(cache.read(entryId)).resolves.toEqual([])
    expect(await fs.readdir(directory)).toEqual([])
  })

  it('ignores an unsafe entry id instead of touching a path', async () => {
    await expect(cache.read('../../etc/passwd')).resolves.toEqual([])
    await expect(cache.remove('../../etc/passwd')).resolves.toBeUndefined()
  })

  it('removes one prompt and clears all of them', async () => {
    await cache.save({ entryId, images: [png('AAAA')] })
    await cache.save({ entryId: otherId, images: [png('BBBB')] })

    await cache.remove(entryId)
    await expect(cache.read(entryId)).resolves.toEqual([])
    await expect(cache.read(otherId)).resolves.toEqual([png('BBBB')])

    await cache.clear()
    await expect(cache.read(otherId)).resolves.toEqual([])
    expect(await fs.readdir(directory)).toEqual(['index.json'])
  })

  it('keeps the newest prompts when the cache is bounded', async () => {
    await cache.save({ entryId, images: [png('AAAA')] })
    await cache.save({ entryId: otherId, images: [png('BBBB')] })
    const newest = '33333333-3333-4333-8333-333333333333'
    await cache.save({ entryId: newest, images: [png('CCCC')] })

    await expect(cache.read(entryId)).resolves.toEqual([])
    await expect(cache.read(otherId)).resolves.toEqual([png('BBBB')])
    expect(await fs.readdir(directory)).not.toContain(`${entryId}-0.png`)
  })

  it('survives a corrupt index without losing the directory', async () => {
    await fs.writeFile(path.join(directory, 'index.json'), '{not json')
    const reopened = new PromptHistoryImageCache(directory)
    await reopened.init()

    await expect(reopened.read(entryId)).resolves.toEqual([])
    await reopened.save({ entryId, images: [png('AAAA')] })
    await expect(reopened.read(entryId)).resolves.toEqual([png('AAAA')])
  })
})
