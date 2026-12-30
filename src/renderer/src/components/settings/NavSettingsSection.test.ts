import { expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { mount } from '@vue/test-utils'
import type { AppSettings } from '@shared/ipc/api-types'
import { SETTINGS_DRAFT_KEY } from './draft-key'
import NavSettingsSection from './NavSettingsSection.vue'
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

it('reorders every configurable menu item and hides or shows it', async () => {
  const draft = ref({
    navOrder: ['skills', 'settings', 'models', 'git', 'workspace', 'ai-sessions'],
    navHidden: [],
    navOverflow: ['git', 'ai-sessions', 'skills']
  } as unknown as AppSettings)
  const wrapper = mount(NavSettingsSection, {
    global: {
      provide: { [SETTINGS_DRAFT_KEY as symbol]: draft },
      mocks: { $t: (key: string) => key }
    }
  })
  try {
    const items = wrapper.findAll('[data-testid="nav-order-item"]')
    expect(items.map((item) => item.attributes('data-nav-id'))).toEqual([
      'skills',
      'models',
      'git',
      'workspace',
      'ai-sessions',
      'prompt',
      'media',
      'canvas'
    ])
    await items[0]!.trigger('keydown', { key: 'ArrowDown' })
    expect(draft.value.navOrder).toEqual([
      'models',
      'settings',
      'skills',
      'git',
      'workspace',
      'ai-sessions',
      'prompt',
      'media',
      'canvas'
    ])

    await wrapper
      .get('[data-nav-id="workspace"] [data-testid="nav-visibility-toggle"]')
      .trigger('click')
    expect(draft.value.navHidden).toEqual(['workspace'])
    expect(wrapper.get('[data-nav-id="workspace"]').attributes('data-hidden')).toBe('true')
    await wrapper
      .get('[data-nav-id="workspace"] [data-testid="nav-visibility-toggle"]')
      .trigger('click')
    expect(draft.value.navHidden).toEqual([])

    await wrapper
      .get('[data-nav-id="media"] [data-testid="nav-visibility-toggle"]')
      .trigger('click')
    expect(draft.value.navHidden).toEqual(['media'])
    await wrapper.get('[data-testid="nav-order-reset"]').trigger('click')
    expect(draft.value.navOrder).toEqual([
      'workspace',
      'settings',
      'git',
      'ai-sessions',
      'prompt',
      'media',
      'canvas',
      'models',
      'skills'
    ])
    expect(draft.value.navHidden).toEqual([])
    expect(draft.value.navOverflow).toEqual(['git', 'ai-sessions', 'skills'])
  } finally {
    wrapper.unmount()
  }
})

it('keeps Settings pinned without a visibility toggle', () => {
  const draft = ref({
    navOrder: [
      'workspace',
      'git',
      'ai-sessions',
      'prompt',
      'media',
      'canvas',
      'models',
      'skills',
      'settings'
    ],
    navHidden: []
  } as unknown as AppSettings)
  const wrapper = mount(NavSettingsSection, {
    global: {
      provide: { [SETTINGS_DRAFT_KEY as symbol]: draft },
      mocks: { $t: (key: string) => key }
    }
  })
  try {
    expect(wrapper.findAll('[data-testid="nav-visibility-toggle"]')).toHaveLength(8)
    expect(wrapper.findAll('[data-testid="nav-overflow-toggle"]')).toHaveLength(8)
    expect(wrapper.find('[data-nav-id="settings"]').exists()).toBe(false)
  } finally {
    wrapper.unmount()
  }
})
