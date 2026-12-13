import { test, expect } from './fixtures'

test.use({ petPacks: true })

test('double-clicking the desktop pet opens the Pi-Harness window', async ({
  page,
  electronApp
}) => {
  const settings = await page.evaluate(() => window.piSwitch.settings.get())
  await page.evaluate((desktopPet) => window.piSwitch.settings.set({ desktopPet }), {
    ...settings.desktopPet,
    enabled: true,
    size: 240,
    physics: false,
    idleVariants: false
  })
  await expect
    .poll(() => electronApp.windows().some((win) => win.url().includes('/pet.html')))
    .toBe(true)
  const pet = electronApp.windows().find((win) => win.url().includes('/pet.html'))!
  const image = pet.locator('#app img')
  await expect(image).toBeVisible()

  const mainWindowVisible = () =>
    electronApp.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().includes('/index.html')
      )
      return win ? win.isVisible() : false
    })

  // Hide the console first so reopening it is the only way it becomes visible.
  const hidden = await electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().includes('/index.html')
    )
    if (!win) return false
    win.hide()
    return win.isVisible()
  })
  expect(hidden).toBe(false)
  await expect.poll(mainWindowVisible).toBe(false)

  const box = (await image.boundingBox())!
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await pet.mouse.dblclick(center.x, center.y)

  await expect.poll(mainWindowVisible).toBe(true)
  await expect
    .poll(() =>
      electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .find((w) => w.webContents.getURL().includes('/index.html'))!
          .isFocused()
      )
    )
    .toBe(true)
})
