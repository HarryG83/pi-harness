import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC_INVOKE } from '@shared/ipc/channels'
import type { IpcHandleRegistrar } from './trusted-ipc'
const mocks = vi.hoisted(() => ({
  ai: vi.fn(),
  instructions: vi.fn(),
  mcp: vi.fn(),
  webSearch: vi.fn(),
  saveWebSearch: vi.fn(),
  imageHost: vi.fn(),
  saveImageHost: vi.fn(),
  uploadImageHost: vi.fn(),
  pair: vi.fn(),
  audio: vi.fn(),
  mute: vi.fn(),
  get: vi.fn(),
  reset: vi.fn()
}))
vi.mock('electron', () => ({ app: { getPath: () => '/fixture', once: vi.fn() } }))
vi.mock('../agent-settings/preferences-service', () => ({
  AgentPreferencesService: class {
    ai = mocks.ai
    instructions = mocks.instructions
    mcp = mocks.mcp
  }
}))
vi.mock('../agent-settings/web-search-service', () => ({
  WebSearchSettingsService: class {
    settings = mocks.webSearch
    save = mocks.saveWebSearch
    resolved = async () => null
  }
}))
vi.mock('../agent-settings/image-host-service', () => ({
  ImageHostService: class {
    settings = mocks.imageHost
    save = mocks.saveImageHost
    upload = mocks.uploadImageHost
  }
}))
vi.mock('../agent-settings/remote-service', () => ({
  RemoteHostService: class {
    pair = mocks.pair
  }
}))
vi.mock('../agent-settings/voice-service', () => ({
  DEFAULT_VOICE: {},
  LiveVoiceService: class {
    audio = mocks.audio
    mute = mocks.mute
    settings = mocks.get
    reset = mocks.reset
  }
}))
import { registerAgentSettingsIpc } from './register-agent-settings'
import type { PiConfigService } from '../pi/config-service'
import type { FileAccessService } from '../files/file-access-service'

describe('agent settings IPC', () => {
  beforeEach(() => vi.clearAllMocks())
  function setup() {
    const handlers = new Map<string, (_event: unknown, ...args: unknown[]) => Promise<unknown>>()
    const ipc = {
      handle: (channel: string, handler: unknown) =>
        handlers.set(channel, handler as (_event: unknown, ...args: unknown[]) => Promise<unknown>)
    } as IpcHandleRegistrar
    registerAgentSettingsIpc(
      ipc,
      (fn) => fn(),
      {} as PiConfigService,
      {} as FileAccessService,
      () => null
    )
    return (channel: string, ...input: unknown[]) => handlers.get(channel)!({}, ...input)
  }
  it('rejects unbounded, unknown and privilege-bearing inputs before calling services', async () => {
    const invoke = setup()
    await expect(invoke(IPC_INVOKE.agentSettingsAiGet, { root: '/outside' })).rejects.toThrow(
      'Invalid'
    )
    await expect(invoke(IPC_INVOKE.agentSettingsAiGet, undefined, 'extra')).rejects.toThrow(
      'Invalid'
    )
    await expect(
      invoke(IPC_INVOKE.agentSettingsInstructionsRead, { root: '/project', command: 'bad' })
    ).rejects.toThrow('Invalid')
    await expect(
      invoke(IPC_INVOKE.agentSettingsInstructionsSave, { content: 'content', revision: 'wrong' })
    ).rejects.toThrow('Invalid')
    await expect(invoke(IPC_INVOKE.agentSettingsMcpSave, { id: '../escape' })).rejects.toThrow(
      'Invalid'
    )
    await expect(
      invoke(IPC_INVOKE.agentSettingsWebSearchSave, {
        defaultProvider: 'deepseek',
        resultCount: 5,
        fetchContent: true,
        providers: { deepseek: { enabled: true, apiKey: 'key', clearKey: true } }
      })
    ).rejects.toThrow('Invalid')
    await expect(
      invoke(IPC_INVOKE.agentSettingsWebSearchSave, {
        defaultProvider: 'unknown-provider',
        resultCount: 5,
        fetchContent: true,
        providers: {}
      })
    ).rejects.toThrow('Invalid')
    await expect(
      invoke(IPC_INVOKE.agentSettingsWebSearchGet, { defaultProvider: 'deepseek' })
    ).rejects.toThrow('Invalid')
    await expect(
      invoke(IPC_INVOKE.agentSettingsImageHostSave, {
        enabled: true,
        provider: 'tencent-cos',
        bucket: 'bucket',
        region: 'ap-chengdu',
        credentials: { secretId: 'id', secretKey: 'key' },
        root: '/outside'
      })
    ).rejects.toThrow('Invalid')
    await expect(
      invoke(IPC_INVOKE.agentSettingsImageHostSave, {
        enabled: true,
        provider: 'wrong-provider'
      })
    ).rejects.toThrow('Invalid')
    await expect(
      invoke(IPC_INVOKE.agentSettingsImageHostSave, {
        enabled: true,
        provider: 'tencent-cos',
        bucket: 'bucket',
        region: 'ap-chengdu',
        publicDomain: 'http://plain.example'
      })
    ).rejects.toThrow('Invalid')
    await expect(
      invoke(IPC_INVOKE.agentSettingsImageHostUpload, { base64: '', mimeType: 'image/png', name: 'x' })
    ).rejects.toThrow('Invalid')
    await expect(
      invoke(IPC_INVOKE.agentSettingsImageHostUpload, {
        base64: 'AAAA',
        mimeType: 'image/png',
        name: 'x',
        targetUrl: 'https://evil.example'
      })
    ).rejects.toThrow('Invalid')
    await expect(
      invoke(IPC_INVOKE.agentSettingsImageHostUpload, {
        base64: 'AAAA',
        mimeType: 'image/png',
        name: 'x',
        extra: true
      })
    ).rejects.toThrow('Invalid')
    await expect(invoke(IPC_INVOKE.agentSettingsImageHostGet, { provider: 'tencent-cos' })).rejects.toThrow(
      'Invalid'
    )
    await expect(
      invoke(IPC_INVOKE.voicePrepare, { sessionId: 'known', shareContext: true, root: '/outside' })
    ).rejects.toThrow('Invalid')
    await expect(
      invoke(IPC_INVOKE.voiceReview, { callId: 'bad', operationId: 'bad', accept: true })
    ).rejects.toThrow('Invalid')
    await expect(
      invoke(IPC_INVOKE.mcpCatalogInstall, {
        catalogId: 'memory',
        revision: 'a'.repeat(64),
        command: 'bad'
      })
    ).rejects.toThrow('Invalid')
    await expect(invoke(IPC_INVOKE.voiceAudio, { callId: 'wrong', data: 'AAAA' })).rejects.toThrow(
      'Invalid'
    )
    await expect(
      invoke(IPC_INVOKE.voiceMute, { callId: '00000000-0000-4000-8000-000000000000', muted: 'yes' })
    ).rejects.toThrow('Invalid')
    await expect(invoke(IPC_INVOKE.voiceMute, { callId: 'wrong', muted: true })).rejects.toThrow(
      'Invalid'
    )
    await expect(invoke(IPC_INVOKE.voiceSettingsReset, { adapter: 'doubao-realtime' })).rejects.toThrow(
      'Invalid'
    )
    await expect(invoke(IPC_INVOKE.voiceSettingsReset, undefined, 'extra')).rejects.toThrow(
      'Invalid'
    )
    await expect(
      invoke(IPC_INVOKE.remoteHostsPair, {
        label: 'Host',
        url: 'ws://outside.test/v1/racp/ws',
        token: 'ppt1.fixture'
      })
    ).rejects.toThrow('Invalid')
    for (const fn of Object.values(mocks)) expect(fn).not.toHaveBeenCalled()
  })
  it('passes only validated data to the Main services', async () => {
    const invoke = setup()
    await invoke(IPC_INVOKE.agentSettingsAiGet)
    await invoke(IPC_INVOKE.agentSettingsInstructionsRead, {})
    await invoke(IPC_INVOKE.agentSettingsMcpList, { root: '/project' })
    await invoke(IPC_INVOKE.agentSettingsWebSearchGet)
    await invoke(IPC_INVOKE.agentSettingsWebSearchSave, {
      defaultProvider: 'deepseek',
      resultCount: 5,
      fetchContent: true,
      providers: { deepseek: { enabled: true, apiKey: 'sk-fixture' } }
    })
    await invoke(IPC_INVOKE.agentSettingsImageHostGet)
    await invoke(IPC_INVOKE.agentSettingsImageHostSave, {
      enabled: true,
      provider: 'aliyun-oss',
      bucket: 'bucket',
      region: 'cn-hangzhou',
      credentials: { accessKeyId: 'LTAI', accessKeySecret: 'oss-secret' }
    })
    await invoke(IPC_INVOKE.agentSettingsImageHostUpload, {
      base64: 'iVBORw0KGgo=',
      mimeType: 'image/png',
      name: 'shot'
    })
    const input = { label: 'Fixture', url: 'ws://127.0.0.1:1234/v1/racp/ws', token: 'ppt1.fixture' }
    await invoke(IPC_INVOKE.remoteHostsPair, input)
    await invoke(IPC_INVOKE.voiceMute, {
      callId: '00000000-0000-4000-8000-000000000000',
      muted: false
    })
    await invoke(IPC_INVOKE.voiceSettingsReset)
    expect(mocks.ai).toHaveBeenCalledOnce()
    expect(mocks.instructions).toHaveBeenCalledWith({})
    expect(mocks.mcp).toHaveBeenCalledWith({ root: '/project' })
    expect(mocks.webSearch).toHaveBeenCalledOnce()
    expect(mocks.saveWebSearch).toHaveBeenCalledWith({
      defaultProvider: 'deepseek',
      resultCount: 5,
      fetchContent: true,
      providers: { deepseek: { enabled: true, apiKey: 'sk-fixture' } }
    })
    expect(mocks.imageHost).toHaveBeenCalledOnce()
    expect(mocks.saveImageHost).toHaveBeenCalledWith({
      enabled: true,
      provider: 'aliyun-oss',
      bucket: 'bucket',
      region: 'cn-hangzhou',
      credentials: { accessKeyId: 'LTAI', accessKeySecret: 'oss-secret' }
    })
    expect(mocks.uploadImageHost).toHaveBeenCalledWith({
      base64: 'iVBORw0KGgo=',
      mimeType: 'image/png',
      name: 'shot'
    })
    expect(mocks.pair).toHaveBeenCalledWith(input)
    expect(mocks.mute).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000000', false)
    expect(mocks.reset).toHaveBeenCalledOnce()
    expect(mocks.reset).toHaveBeenCalledWith()
  })

  it('returns the web search service so the agent can resolve credentials', () => {
    const handlers = new Map<string, unknown>()
    const ipc = {
      handle: (channel: string, handler: unknown) => handlers.set(channel, handler)
    } as IpcHandleRegistrar
    const service = registerAgentSettingsIpc(
      ipc,
      (fn) => fn(),
      {} as PiConfigService,
      {} as FileAccessService,
      () => null
    )
    // The runtime's customTools depend on this instance, not a fresh one.
    expect(service).toBeDefined()
    expect(typeof service.resolved).toBe('function')
  })
})
