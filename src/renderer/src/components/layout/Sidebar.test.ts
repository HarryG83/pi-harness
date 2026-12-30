import { afterEach, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import Sidebar from './Sidebar.vue'
import { DEFAULT_NAV_ORDER, type NavItemId } from '@shared/constants/navigation'

const mockSettings = vi.hoisted(() => ({
  settings: {
    navOrder: [] as NavItemId[],
    navHidden: [] as NavItemId[],
    navOverflow: undefined as NavItemId[] | undefined
  }
}))
vi.mock('@renderer/stores/settings', () => ({
  useSettingsStore: () => mockSettings
}))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
const wrappers: ReturnType<typeof mount>[] = []
afterEach(() => {
  wrappers.forEach((wrapper) => wrapper.unmount())
  wrappers.length = 0
  localStorage.clear()
  mockSettings.settings.navOrder = [...DEFAULT_NAV_ORDER]
  mockSettings.settings.navHidden = []
  mockSettings.settings.navOverflow = undefined
})
async function render(route: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }]
  })
  await router.push(route)
  const wrapper = mount(Sidebar, { global: { plugins: [router] } })
  wrappers.push(wrapper)
  return wrapper
}
it.each(['[]', '["git","skills"]', 'not json'])(
  'keeps the default rail order despite legacy pin state (%s)',
  async (pins) => {
    localStorage.setItem('pi-harness.navigation-pins.v1', pins)
    mockSettings.settings.navOrder = [...DEFAULT_NAV_ORDER]
    const wrapper = await render('/workspace')
    expect(wrapper.findAll('nav a').map((link) => link.attributes('href'))).toEqual([
      '/workspace',
      '/prompt',
      '/media',
      '/canvas',
      '/models'
    ])
    expect(wrapper.findAll('nav a')[0]!.attributes('aria-label')).toBe('nav.home')
    expect(wrapper.get('[data-testid="navigation-settings"]').attributes('href')).toBe('/settings')
    for (const link of wrapper.findAll('a')) {
      expect(link.text()).toBe('')
      expect(link.attributes('aria-label')).toMatch(/^nav\./)
    }
  }
)
it('renders the rail in the configured order and hides hidden items', async () => {
  mockSettings.settings.navOrder = ['prompt', ...DEFAULT_NAV_ORDER.filter((id) => id !== 'prompt')]
  mockSettings.settings.navHidden = ['workspace', 'media']
  const wrapper = await render('/prompt')
  expect(wrapper.findAll('nav a').map((link) => link.attributes('href'))).toEqual([
    '/prompt',
    '/canvas',
    '/models'
  ])
})
it('moves items filed under More out of the rail', async () => {
  mockSettings.settings.navOrder = [...DEFAULT_NAV_ORDER]
  mockSettings.settings.navOverflow = ['workspace', 'git', 'ai-sessions', 'skills']
  const wrapper = await render('/workspace')
  expect(wrapper.findAll('nav a').map((link) => link.attributes('href'))).toEqual([
    '/prompt',
    '/media',
    '/canvas',
    '/models'
  ])
  expect(wrapper.find('[data-testid="navigation-more"]').exists()).toBe(true)
})
it('omits the More trigger when every overflow item is hidden', async () => {
  mockSettings.settings.navOrder = [...DEFAULT_NAV_ORDER]
  mockSettings.settings.navHidden = ['git', 'ai-sessions', 'skills']
  const wrapper = await render('/workspace')
  expect(wrapper.find('[data-testid="navigation-more"]').exists()).toBe(false)
})
it.each(['/git', '/ai-sessions', '/skills'])('marks More active for %s', async (route) => {
  mockSettings.settings.navOrder = [...DEFAULT_NAV_ORDER]
  mockSettings.settings.navHidden = []
  const wrapper = await render(route)
  expect(wrapper.get('[data-testid="navigation-more"]').classes()).toContain(
    'bg-[var(--bg-surface-raised)]'
  )
})
it('keeps Settings selected separately from More', async () => {
  mockSettings.settings.navOrder = [...DEFAULT_NAV_ORDER]
  mockSettings.settings.navHidden = []
  const wrapper = await render('/settings/general')
  expect(wrapper.get('[data-testid="navigation-settings"]').classes()).toContain(
    'bg-[var(--bg-surface-raised)]'
  )
  expect(wrapper.get('[data-testid="navigation-more"]').classes()).not.toContain(
    'bg-[var(--bg-surface-raised)]'
  )
})
