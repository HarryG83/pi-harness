import { describe, expect, it } from 'vitest'
import { redactSecrets, redactSecretText } from './logger'

describe('logger secret redaction', () => {
  it('redacts credentials embedded in strings and URLs', () => {
    const input = 'POST https://example.test/models/x?key=AIza-secret Bearer sk-live-secretvalue'
    const output = redactSecretText(input)

    expect(output).not.toContain('AIza-secret')
    expect(output).not.toContain('sk-live-secretvalue')
    expect(output).toContain('?key=••••••••••')
  })

  it('does not expose child-process command arguments from Error objects', () => {
    const error = Object.assign(
      new Error('Command failed: security add-generic-password -w plaintext-secret'),
      {
        code: 1,
        cmd: 'security add-generic-password -w plaintext-secret'
      }
    )

    const output = redactSecrets(error) as Record<string, unknown>
    expect(JSON.stringify(output)).not.toContain('plaintext-secret')
    expect(output).not.toHaveProperty('cmd')
    expect(output).toMatchObject({ name: 'Error', code: 1 })
  })

  it('redacts nested values by secret-shaped keys', () => {
    expect(redactSecrets({ headers: { Authorization: 'Bearer secret' } })).toEqual({
      headers: { Authorization: '••••••••••' }
    })
  })

  it('does not leak the original object through circular references', () => {
    const input: Record<string, unknown> = { token: 'plain-secret' }
    input.self = input

    const output = redactSecrets(input)

    expect(output).toEqual({ token: '••••••••••', self: '[Circular]' })
    expect(JSON.stringify(output)).not.toContain('plain-secret')
  })
})

describe('logger main log file', () => {
  it('writes redacted lines to the installed log file and flushes them', async () => {
    const { mkdtemp, readFile, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const path = await import('node:path')
    const dir = await mkdtemp(path.join(tmpdir(), 'pi-harness-log-'))
    const file = path.join(dir, 'logs', 'main.log')
    try {
      const { flushLogFile, log, setLogFilePath } = await import('./logger')
      setLogFilePath(file)
      log.media.info('image: request started', { providerKey: 'openai', modelId: 'gpt-image-1' })
      log.media.warn('image: provider answered with an error status', {
        httpStatus: 401,
        detail: 'Bearer sk-live-secretvalue'
      })
      log.prompt.warn('prompt output rejected', { reason: 'JSON parse failed', raw: 'not json' })
      await flushLogFile()
      const content = await readFile(file, 'utf8')
      expect(content).toContain('[media] image: request started')
      expect(content).toContain('[prompt-studio] prompt output rejected')
      expect(content).toContain('JSON parse failed')
      expect(content).not.toContain('sk-live-secretvalue')
    } finally {
      const { setLogFilePath } = await import('./logger')
      setLogFilePath(null)
      await rm(dir, { recursive: true, force: true })
    }
  })
})
