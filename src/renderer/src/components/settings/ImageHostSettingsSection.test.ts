import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { i18n } from '@renderer/i18n'
import { emptyImageHostSettings, type ImageHostSettings } from '@shared/agent-settings/image-host'
import ImageHostSettingsSection from './ImageHostSettingsSection.vue'

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
  openExternal: vi.fn()
}))
vi.mock('@renderer/composables/useApi', () => ({
  getApi: () => ({
    agentSettings: { imageHost: { get: mocks.get, save: mocks.save } },
    system: { openExternal: mocks.openExternal }
  })
}))

let wrapper: VueWrapper | undefined
beforeEach(() => {
  vi.clearAllMocks()
  i18n.global.locale.value = 'zh-CN'
  mocks.get.mockResolvedValue({ ...emptyImageHostSettings })
  mocks.save.mockImplementation(async (input: unknown) => ({
    ...emptyImageHostSettings,
    ...(input as object)
  }))
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

async function render(settings: Partial<ImageHostSettings> = {}) {
  mocks.get.mockResolvedValue({ ...emptyImageHostSettings, ...settings })
  wrapper = mount(ImageHostSettingsSection, { global: { plugins: [i18n] } })
  await flushPromises()
  return wrapper
}

describe('image host settings section', () => {
  it('offers Tencent COS, Alibaba Cloud OSS and Qiniu Kodo', async () => {
    const view = await render()
    const select = view.get('[data-testid="image-host-provider"]')
    expect((select.element as HTMLSelectElement).value).toBe('tencent-cos')
    expect(view.text()).toContain('腾讯云 COS')
    await select.setValue('aliyun-oss')
    expect(view.text()).toContain('AccessKey ID')
    await select.setValue('qiniu-kodo')
    expect(view.text()).toContain('七牛云 Kodo')
    expect(view.text()).toContain('Secret Key')
  })

  it('requires a bucket, region and credentials before enabling', async () => {
    const view = await render()
    await view.get('[data-testid="image-host-enabled"]').trigger('click')
    await view.get('form').trigger('submit')
    await flushPromises()
    expect(view.get('[role="alert"]').text()).toContain('存储桶')
    expect(mocks.save).not.toHaveBeenCalled()

    await view.get('[data-testid="image-host-bucket"]').setValue('my-bucket')
    await view.get('[data-testid="image-host-region"]').setValue('ap-chengdu')
    await view.get('form').trigger('submit')
    await flushPromises()
    expect(view.get('[role="alert"]').text()).toContain('密钥')
    expect(mocks.save).not.toHaveBeenCalled()
  })

  it('saves the provider configuration without writing secret values back to the form', async () => {
    const view = await render()
    await view.get('[data-testid="image-host-enabled"]').trigger('click')
    await view.get('[data-testid="image-host-provider"]').setValue('qiniu-kodo')
    await view.get('[data-testid="image-host-bucket"]').setValue('kodo-bucket')
    await view.get('[data-testid="image-host-region"]').setValue('z0')
    await view.get('[data-testid="image-host-prefix"]').setValue('images')
    await view.get('[data-testid="image-host-credential-accessKey"]').setValue('qiniu-ak')
    await view.get('[data-testid="image-host-credential-secretKeyQiniu"]').setValue('qiniu-sk')
    await view.get('form').trigger('submit')
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledWith({
      enabled: true,
      provider: 'qiniu-kodo',
      bucket: 'kodo-bucket',
      region: 'z0',
      pathPrefix: 'images',
      credentials: { accessKey: 'qiniu-ak', secretKeyQiniu: 'qiniu-sk' }
    })
    expect(view.get('[role="status"]').text()).toContain('已保存')
    const credential = view.get('[data-testid="image-host-credential-secretKeyQiniu"]')
      .element as HTMLInputElement
    expect(credential.value).toBe('')
  })

  it('shows saved credentials as present and lets the user clear them', async () => {
    const view = await render({
      enabled: true,
      provider: 'aliyun-oss',
      bucket: 'bucket',
      region: 'cn-hangzhou',
      hasCredentials: { accessKeyId: true, accessKeySecret: true },
      values: { accessKeyId: 'LTAI-saved-id', accessKeySecret: 'saved-oss-secret' }
    })
    mocks.save.mockImplementation(async (input: { clear?: string[] }) => ({
      ...emptyImageHostSettings,
      provider: 'aliyun-oss' as const,
      bucket: 'bucket',
      region: 'cn-hangzhou',
      enabled: true,
      hasCredentials: input.clear?.length
        ? { accessKeyId: true }
        : { accessKeyId: true, accessKeySecret: true }
    }))
    const secret = view.get('[data-testid="image-host-credential-accessKeySecret"]')
      .element as HTMLInputElement
    const idInput = view.get('[data-testid="image-host-credential-accessKeyId"]')
      .element as HTMLInputElement
    // Saved credentials are filled in so the eye toggles between masked and plaintext.
    expect(secret.type).toBe('password')
    expect(secret.value).toBe('saved-oss-secret')
    expect(idInput.value).toBe('LTAI-saved-id')
    await view.get('[data-testid="image-host-clear-accessKeySecret"]').trigger('click')
    await flushPromises()
    // Clearing a required credential blocks enabling until a new value is entered.
    await view.get('form').trigger('submit')
    await flushPromises()
    expect(view.get('[role="alert"]').text()).toContain('密钥')
    expect(mocks.save).not.toHaveBeenCalled()
    // With a replacement value the cleared secret is dropped on save.
    await view.get('[data-testid="image-host-credential-accessKeySecret"]').setValue('new-secret')
    await view.get('form').trigger('submit')
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledWith({
      enabled: true,
      provider: 'aliyun-oss',
      bucket: 'bucket',
      region: 'cn-hangzhou',
      credentials: { accessKeySecret: 'new-secret' }
    })
  })

  it('rejects a non-https custom domain', async () => {
    const view = await render({
      provider: 'tencent-cos',
      bucket: 'b',
      region: 'ap-chengdu',
      hasCredentials: { secretId: true, secretKey: true }
    })
    await view.get('[data-testid="image-host-domain"]').setValue('http://cdn.example.com')
    await view.get('form').trigger('submit')
    await flushPromises()
    expect(view.get('[role="alert"]').text()).toContain('https://')
    expect(mocks.save).not.toHaveBeenCalled()
  })

  it('toggles secret field visibility with the eye button at the input end', async () => {
    const view = await render({
      provider: 'tencent-cos',
      bucket: 'b',
      region: 'ap-chengdu',
      hasCredentials: { secretId: true, secretKey: true },
      values: { secretId: 'AKID-saved', secretKey: 'saved-cos-secret' }
    })
    const secretInput = view.get('[data-testid="image-host-credential-secretKey"]')
      .element as HTMLInputElement
    const idInput = view.get('[data-testid="image-host-credential-secretId"]')
      .element as HTMLInputElement
    // SecretKey starts masked; the public SecretId stays readable but can be hidden too.
    expect(secretInput.type).toBe('password')
    expect(idInput.type).toBe('text')
    const secretEye = secretInput.parentElement!.querySelector('button')!
    const idEye = idInput.parentElement!.querySelector('button')!
    expect(secretEye.getAttribute('aria-label')).toContain('SecretKey')
    expect(idEye.getAttribute('aria-label')).toContain('SecretId')
    // The saved value stays in the field; the eye switches mask and plaintext.
    expect(secretInput.value).toBe('saved-cos-secret')
    expect(idInput.value).toBe('AKID-saved')
    secretEye.click()
    idEye.click()
    await flushPromises()
    expect(secretInput.type).toBe('text')
    expect(secretInput.value).toBe('saved-cos-secret')
    expect(idInput.type).toBe('password')
    expect(idInput.value).toBe('AKID-saved')
    secretEye.click()
    idEye.click()
    await flushPromises()
    expect(secretInput.type).toBe('password')
    expect(secretInput.value).toBe('saved-cos-secret')
    expect(idInput.type).toBe('text')
    expect(idInput.value).toBe('AKID-saved')
  })

  it('opens the provider documentation', async () => {
    const view = await render()
    await view.get('[data-testid="image-host-provider"]').setValue('qiniu-kodo')
    await view.get('button[aria-label="文档 qiniu-kodo"]').trigger('click')
    expect(mocks.openExternal).toHaveBeenCalledWith('https://developer.qiniu.com/kodo/1312/upload')
  })
})
