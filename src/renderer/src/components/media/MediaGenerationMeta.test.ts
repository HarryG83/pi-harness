import { afterEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { i18n } from '@renderer/i18n'
import { formatDateTime } from '@renderer/utils/format'
import MediaGenerationMeta from './MediaGenerationMeta.vue'

const wrappers: VueWrapper[] = []
const createdAt = Date.UTC(2026, 3, 21, 9, 30, 5)

function mountMeta() {
  const wrapper = mount(MediaGenerationMeta, {
    props: { modelId: 'gpt-image-2-2026-04-21', createdAt, timeLabel: '生成时间' },
    global: { plugins: [i18n] }
  })
  wrappers.push(wrapper)
  return wrapper
}

afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
})

describe('MediaGenerationMeta', () => {
  it('shows the model that produced the media and when it was generated', () => {
    const wrapper = mountMeta()
    expect(wrapper.get('.media-meta__model').text()).toBe('gpt-image-2-2026-04-21')
    const time = wrapper.get('time')
    expect(time.text()).toBe(formatDateTime(createdAt, i18n.global.locale.value))
    expect(time.attributes('datetime')).toBe(new Date(createdAt).toISOString())
    expect(time.attributes('title')).toBe('生成时间')
  })
})
