import fs from 'node:fs'
import path from 'node:path'
import { createServer, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { expect, test } from './fixtures'

const modelId = 'gpt-image-2-2026-04-21'

test('opens Images below Home and shows the gallery with a floating composer', async ({
  page
}, testInfo) => {
  const links = page.getByTestId('app-navigation-rail').locator('nav a')
  await expect(links.nth(2)).toHaveAttribute('href', '#/media')
  await links.nth(2).click()
  await page.getByTestId('media-tab-image').click()
  const studio = page.getByTestId('image-studio')
  await expect(studio).toBeVisible()
  // The image page is a single panel now: no featured/templates sections.
  await expect(studio.getByTestId('image-studio-featured')).toHaveCount(0)
  await expect(studio.getByTestId('image-studio-templates')).toHaveCount(0)
  await expect(studio.getByTestId('image-studio-library')).toHaveCount(0)
  await expect(studio.getByText('生成的图像会保存在这里。')).toBeVisible()
  const model = studio.getByRole('button', { name: '选择模型' })
  await model.click()
  await expect(page.getByRole('option', { name: '暂无已配置的图像模型' })).toBeDisabled()
  await expect(page).toHaveURL(/#\/media\/image$/)
  await model.press('Escape')
  await expect(studio.getByRole('button', { name: '输出尺寸' })).toHaveCount(0)
  await expect(studio.getByRole('button', { name: '生成强度' })).toHaveCount(0)
  await expect(studio.getByTestId('image-studio-generate')).toBeDisabled()
  const gallery = studio.getByRole('main')
  const prompt = studio.getByTestId('image-studio-prompt')
  const galleryBox = (await gallery.boundingBox())!
  const promptBox = (await prompt.boundingBox())!
  expect(promptBox.y).toBeGreaterThan(galleryBox.y + galleryBox.height * 0.65)
  expect(promptBox.y).toBeLessThan(galleryBox.y + galleryBox.height)
  await page.screenshot({ path: testInfo.outputPath('image-studio-layout.png') })
})

test('selects image models from all configured providers including hidden models and uses their chosen strength', async ({
  page
}, testInfo) => {
  const imagePath = path.join(import.meta.dirname, 'fixtures', 'portrait.png')
  const image = fs.readFileSync(imagePath)
  const requests: { url: string; contentType: string; body: string }[] = []
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    requests.push({
      url: request.url ?? '',
      contentType: request.headers['content-type'] ?? '',
      body: Buffer.concat(chunks).toString('utf8')
    })
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ data: [{ b64_json: image.toString('base64') }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Image API fixture did not bind')
    await page.evaluate(
      async ({ baseUrl, modelId }) => {
        const common = {
          protocol: 'openai-completions' as const,
          apiKey: null,
          headers: {},
          authHeader: false,
          enabled: true,
          timeout: null
        }
        await window.piSwitch.providers.create({
          ...common,
          key: 'first-fixture',
          name: 'First Studio',
          displayName: 'First Studio',
          baseUrl: baseUrl.replace('/v1', '/first/v1'),
          defaultModelId: 'gpt-image-1.5'
        })
        await window.piSwitch.providers.create({
          ...common,
          key: 'art-fixture',
          name: 'Second Studio',
          displayName: 'Second Studio',
          baseUrl,
          defaultModelId: modelId
        })
        const hidden = (await window.piSwitch.models.list()).find(
          (model) => model.modelId === modelId && model.providerId === 'art-fixture'
        )!
        await window.piSwitch.models.setVisibility([{ id: hidden.id, enabled: false }])
      },
      { baseUrl: `http://127.0.0.1:${address.port}/v1`, modelId }
    )

    await page.reload()
    await expect(page.getByTestId('startup-animation')).toHaveCount(0)
    await page.locator('a[href="#/media"]').click()
    await page.getByTestId('media-tab-image').click()
    await expect(page).toHaveURL(/#\/media\/image$/)

    const studio = page.getByTestId('image-studio')
    await studio.getByRole('button', { name: '选择模型' }).click()
    const vendors = page.locator('[data-select-cascade-group]')
    const first = vendors.filter({ hasText: 'First Studio' })
    await expect(first).toBeVisible()
    await first.hover()
    await expect(
      page.locator('[data-select-cascade-submenu]').getByRole('option', { name: 'gpt-image-1.5' })
    ).toBeEnabled()
    const second = vendors.filter({ hasText: 'Second Studio' })
    await second.hover()
    await page.screenshot({ path: testInfo.outputPath('image-studio-model-menu.png') })
    await page
      .locator('[data-select-cascade-submenu]')
      .getByRole('option', { name: modelId })
      .click()
    await expect(page.getByTestId('image-studio-model')).toContainText(modelId)
    await expect(page).toHaveURL(/#\/media\/image$/)
    const quality = studio.getByRole('button', { name: '生成强度' })
    await quality.click()
    const slider = page.getByRole('dialog', { name: '生成强度' }).getByRole('slider')
    await expect(slider).toHaveAttribute('aria-valuetext', '自动')
    const sliderBox = (await slider.boundingBox())!
    await slider.click({ position: { x: sliderBox.width * 0.65, y: sliderBox.height / 2 } })
    await expect(slider).toHaveAttribute('aria-valuetext', '高')
    await page.screenshot({ path: testInfo.outputPath('image-studio-strength.png') })
    // Strength stops follow the infinite-canvas levels: auto, low, medium, high, xhigh, max.
    await slider.press('End')
    await expect(slider).toHaveAttribute('aria-valuetext', '最高')
    await slider.press('ArrowLeft')
    await expect(slider).toHaveAttribute('aria-valuetext', '超高')
    await slider.press('ArrowLeft')
    await expect(slider).toHaveAttribute('aria-valuetext', '高')
    await slider.press('Escape')
    await expect(slider).toHaveCount(0)
    await expect(quality).toHaveText('高')
    await expect(studio.getByRole('button', { name: '输出尺寸' })).toHaveCount(0)
    const prompt = page.getByTestId('image-studio-prompt')
    await prompt.fill('A study of coastal light')
    await prompt.press('Enter')
    const card = page.getByTestId('studio-image')
    await expect(card).toHaveCount(1)
    await expect(card.getByRole('img')).toBeVisible()
    // The generated image states which model produced it and when.
    const cardMeta = card.getByTestId('media-generation-meta')
    await expect(cardMeta).toContainText(modelId)
    await expect(cardMeta.locator('time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/)
    expect(requests[0]?.url).toBe('/v1/images/generations')
    expect(JSON.parse(requests[0]!.body)).toEqual({
      model: modelId,
      prompt: 'A study of coastal light',
      quality: 'high'
    })

    await page
      .getByTestId('image-studio-reference')
      .setInputFiles(path.join(import.meta.dirname, 'fixtures', 'portrait.png'))
    await expect(page.getByText('portrait.png')).toBeVisible()
    await prompt.fill('Add warmer light')
    await page.getByTestId('image-studio-generate').click()
    await expect(card).toHaveCount(2)
    expect(requests[1]?.url).toBe('/v1/images/edits')
    expect(requests[1]?.contentType).toContain('application/json')
    const editBody = JSON.parse(requests[1]!.body)
    expect(editBody.prompt).toBe('Add warmer light')
    expect(editBody.quality).toBe('high')
    expect(editBody.images).toEqual([
      { image_url: expect.stringMatching(/^data:image\/png;base64,/) }
    ])
    expect(editBody.size).toBeUndefined()
    expect(editBody.response_format).toBeUndefined()

    await card.last().getByTestId('studio-image-markup').click()
    const markup = page.getByRole('dialog', { name: '标注修改' })
    await expect(markup).toBeVisible()
    const stage = markup.getByTestId('image-markup-canvas')
    const shown = stage.locator('img')
    await expect(shown).toBeVisible()
    await shown.evaluate((element: HTMLImageElement) => element.decode())
    const box = (await stage.boundingBox())!
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.3, { steps: 6 })
    await page.mouse.up()
    const marks = markup.getByTestId('image-markup-item')
    await expect(marks).toHaveCount(1)
    await marks.first().getByRole('textbox').fill('Replace the sky with warm clouds')
    await markup.getByTestId('image-markup-apply').click()
    await expect(markup).toHaveCount(0)
    await expect(page.getByTestId('image-studio-marks')).toHaveText('1 处标注')

    await prompt.fill('Add warmer light')
    await page.getByTestId('image-studio-generate').click()
    await expect(card).toHaveCount(3)
    await expect(page.getByTestId('image-studio-marks')).toHaveCount(0)
    expect(requests[2]?.url).toBe('/v1/images/edits')
    expect(requests[2]?.contentType).toContain('multipart/form-data')
    expect(requests[2]?.body).toContain('Add warmer light')
    expect(requests[2]?.body).toContain('1. Painted area at the top left')
    expect(requests[2]?.body).toContain('Replace the sky with warm clouds')
    expect(requests[2]?.body).toMatch(/name="mask"; filename="mask\.png"/)
    expect(requests[2]?.body).toMatch(/name="quality"\r\n\r\nhigh/)

    await page.reload()
    await expect(card).toHaveCount(3)
    await expect(card.first().getByRole('img')).toBeVisible()
    await card.first().getByRole('button', { name: '生成结果' }).click()
    await expect(page.getByTestId('chat-image-preview')).toBeVisible()
    await expect(page.getByTestId('chat-image-copy')).toBeVisible()
    await expect(page.getByTestId('chat-image-download')).toBeVisible()
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('shows an image generation placeholder in chat and replaces it with the saved result', async ({
  page
}) => {
  const image = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'portrait.png'))
  const pending: ServerResponse[] = []
  const server = createServer((request, response) => {
    request.once('end', () => pending.push(response))
    request.resume()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Image API fixture did not bind')
    await page.evaluate(
      async ({ baseUrl, modelId }) => {
        await window.piSwitch.providers.create({
          key: 'chat-image-fixture',
          name: 'Chat Image Fixture',
          displayName: 'Chat Image Fixture',
          protocol: 'openai-completions',
          apiKey: null,
          headers: {},
          authHeader: false,
          enabled: true,
          timeout: null,
          baseUrl,
          defaultModelId: modelId
        })
      },
      { baseUrl: `http://127.0.0.1:${address.port}/v1`, modelId }
    )
    await page.reload()
    await page.locator('a[href="#/workspace"]').click()
    await page.getByTestId('workspace-new-session').click()
    const picker = page.getByTestId('workspace-model-select').getByRole('button')
    await picker.click()
    const allProviders = page.getByTestId('composer-model-panel').getByRole('button', {
      name: '全部提供商'
    })
    if (await allProviders.isVisible()) await allProviders.click()
    await page
      .getByTestId('composer-vendor-panel')
      .getByRole('button', { name: 'Chat Image Fixture' })
      .hover()
    await page.getByTestId('composer-model-panel').getByRole('option', { name: modelId }).click()
    await expect(picker).toContainText(modelId)

    const chat = page.getByTestId('chat-scroller')
    const editor = page.getByTestId('composer-editor')
    const placeholder = chat.getByTestId('chat-image-generating')
    const result = chat.getByTestId('assistant-message-image')
    await editor.fill('Draw a lighthouse at dusk')
    await editor.press('Enter')
    await expect(placeholder).toHaveText('正在生成图片…')
    await expect(result).toHaveCount(0)
    await expect.poll(() => pending.length).toBe(1)
    pending[0].writeHead(200, { 'Content-Type': 'application/json' })
    pending[0].end(JSON.stringify({ data: [{ b64_json: image.toString('base64') }] }))
    await expect(placeholder).toHaveCount(0)
    await expect(result).toBeVisible()
    await result.locator('img').evaluate((element: HTMLImageElement) => element.decode())
    await expect(editor).toBeEditable()

    await editor.fill('Draw a second lighthouse')
    await editor.press('Enter')
    await expect(placeholder).toBeVisible()
    await expect.poll(() => pending.length).toBe(2)
    pending[1].writeHead(400, { 'Content-Type': 'application/json' })
    pending[1].end(JSON.stringify({ error: { message: 'Fixture image request failed' } }))
    await expect(placeholder).toHaveCount(0)
    await expect(chat.getByRole('alert')).toBeVisible()
    await expect(editor).toHaveText('Draw a second lighthouse')
    await expect(result).toHaveCount(1)

    await page.reload()
    await expect(result).toBeVisible()
    await result.click()
    await expect(page.getByTestId('chat-image-preview')).toBeVisible()
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
