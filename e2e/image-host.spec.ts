import fs from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from './fixtures'

test.describe('Image hosting settings', () => {
  test('configures Tencent COS, Alibaba Cloud OSS and Qiniu Kodo and saves credentials in image-host.json', async ({
    page,
    testUserData
  }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.locator('a[href="#/settings"]').click()
    const entry = page.getByTestId('settings-section-image-host')
    await expect(entry).toBeVisible()
    // The image host tab lives in the Agents group, not Preferences.
    const agentsGroup = page.locator('[data-testid="settings-home"] > div', {
      has: page.getByRole('heading', { name: '智能体' })
    })
    await expect(agentsGroup.getByTestId('settings-section-image-host')).toBeVisible()
    await entry.click()
    const panel = page.getByTestId('image-host-settings')
    await expect(panel).toBeVisible()
    await expect(page.locator('h1')).toContainText('图床')

    // There is exactly one switch, and enabling it needs bucket, region and credentials.
    await expect(panel.getByTestId('image-host-master-toggle')).toHaveCount(0)
    await expect(panel.getByRole('switch')).toHaveCount(1)
    await expect(panel.getByTestId('image-host-enabled')).toHaveAttribute('aria-checked', 'false')
    await panel.getByTestId('image-host-enabled').click()
    await panel.getByRole('button', { name: '保存图床设置' }).click()
    await expect(panel.getByRole('alert')).toContainText('存储桶')
    await expect(panel.getByRole('alert')).not.toContainText('imageHost')

    await panel.getByRole('textbox', { name: '存储桶' }).fill('cos-bucket')
    await panel.getByRole('textbox', { name: '地域' }).fill('ap-chengdu')
    await panel.getByLabel('SecretId', { exact: true }).fill('AKID-e2e-fixture')
    await panel.getByLabel('SecretKey', { exact: true }).fill('cos-secret-e2e')
    await panel.getByRole('textbox', { name: '路径前缀' }).fill('images')
    await panel.getByRole('button', { name: '保存图床设置' }).click()
    await expect(panel.getByRole('status')).toContainText('已保存')

    const stored = JSON.parse(await fs.readFile(path.join(testUserData, 'image-host.json'), 'utf8'))
    expect(stored).toMatchObject({
      enabled: true,
      provider: 'tencent-cos',
      bucket: 'cos-bucket',
      region: 'ap-chengdu',
      pathPrefix: 'images',
      credentials: { secretId: 'AKID-e2e-fixture', secretKey: 'cos-secret-e2e' }
    })
    const secretInput = panel.getByLabel('SecretKey', { exact: true })
    // The saved values are filled back in, so hiding shows a mask rather than the value.
    await expect(secretInput).toHaveValue('cos-secret-e2e')
    await expect(panel.getByLabel('SecretId', { exact: true })).toHaveValue('AKID-e2e-fixture')
    const secret = panel.getByLabel('SecretKey', { exact: true })
    const id = panel.getByLabel('SecretId', { exact: true })
    await expect(secret).toHaveAttribute('type', 'password')
    await expect(id).toHaveAttribute('type', 'text')
    const secretEye = secret.locator('xpath=..').locator('button')
    const idEye = id.locator('xpath=..').locator('button')
    await expect(secretEye).toBeVisible()
    await expect(idEye).toBeVisible()
    await secretEye.click()
    await idEye.click()
    await expect(secret).toHaveAttribute('type', 'text')
    await expect(secret).toHaveValue('cos-secret-e2e')
    await expect(id).toHaveAttribute('type', 'password')
    await expect(id).toHaveValue('AKID-e2e-fixture')
    await secretEye.click()
    await idEye.click()
    await expect(secret).toHaveAttribute('type', 'password')
    await expect(secret).toHaveValue('cos-secret-e2e')
    await expect(id).toHaveAttribute('type', 'text')
    await expect(id).toHaveValue('AKID-e2e-fixture')
    // The remove button shares the input row and sits at its trailing end.
    const clearButton = panel.getByTestId('image-host-clear-secretKey')
    await expect(clearButton).toBeVisible()
    const fieldBox = (await secretInput.boundingBox())!
    const buttonBox = (await clearButton.boundingBox())!
    expect(buttonBox.x).toBeGreaterThanOrEqual(fieldBox.x + fieldBox.width)
    expect(Math.abs(buttonBox.y + buttonBox.height / 2 - (fieldBox.y + fieldBox.height / 2))).toBeLessThan(
      6
    )

    // Switching provider offers that provider's credential fields only.
    await panel.getByRole('combobox', { name: '服务商' }).selectOption('aliyun-oss')
    await expect(panel.getByLabel('AccessKey ID', { exact: true })).toBeVisible()
    await expect(panel.getByLabel('SecretId', { exact: true })).toHaveCount(0)
    await panel.getByTestId('image-host-enabled').click()
    await panel.getByRole('combobox', { name: '服务商' }).selectOption('qiniu-kodo')
    await expect(panel.getByLabel('Access Key', { exact: true })).toBeVisible()
    await expect(panel.getByLabel('Secret Key', { exact: true })).toBeVisible()
    await expect(panel.getByRole('textbox', { name: '地域' })).toHaveAttribute('placeholder', 'z0')

    // Reloading keeps the saved provider and the saved credential presence.
    await page.reload()
    await expect(page.getByTestId('startup-animation')).toBeHidden({ timeout: 12_000 })
    await page.locator('a[href="#/settings"]').click()
    await page.getByTestId('settings-section-image-host').click()
    await expect(page.getByTestId('image-host-provider')).toHaveValue('tencent-cos')
    await expect(page.getByRole('textbox', { name: '存储桶' })).toHaveValue('cos-bucket')
    await expect(page.getByTestId('image-host-enabled')).toHaveAttribute('aria-checked', 'true')
    expect(errors).toEqual([])
  })

  test('uploads through main and reports when hosting is not enabled', async ({ page }) => {
    await page.locator('a[href="#/settings"]').click()
    await page.getByTestId('settings-section-image-host').click()
    const upload = () =>
      page.evaluate(() =>
        window.piSwitch.agentSettings.imageHost
          .upload({ base64: 'iVBORw0KGgo=', mimeType: 'image/png', name: 'shot' })
          .then(
            (value) => ({ ok: true, value }),
            (error: { userMessage?: string; message?: string }) => ({
              ok: false,
              message: error.userMessage ?? error.message
            })
          )
      )
    // The single switch is off: uploads are refused.
    expect(await upload()).toEqual({ ok: false, message: expect.stringContaining('not enabled') })

    const panel = page.getByTestId('image-host-settings')
    await panel.getByTestId('image-host-enabled').click()
    await panel.getByRole('textbox', { name: '存储桶' }).fill('cos-bucket')
    await panel.getByRole('textbox', { name: '地域' }).fill('ap-chengdu')
    await panel.getByLabel('SecretId', { exact: true }).fill('AKID-e2e-fixture')
    await panel.getByLabel('SecretKey', { exact: true }).fill('cos-secret-e2e')
    await panel.getByRole('button', { name: '保存图床设置' }).click()
    await expect(panel.getByRole('status')).toContainText('已保存')
    // The saved configuration is enabled; turning it off again blocks uploads.
    await panel.getByTestId('image-host-enabled').click()
    await panel.getByRole('button', { name: '保存图床设置' }).click()
    await expect(panel.getByRole('status')).toContainText('已保存')
    expect(await upload()).toEqual({ ok: false, message: expect.stringContaining('not enabled') })
  })
})
