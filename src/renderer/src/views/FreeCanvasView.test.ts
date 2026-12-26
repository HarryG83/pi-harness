import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import FreeCanvasView from './FreeCanvasView.vue'

const bridge = vi.hoisted(() => {
  let failureListener: ((payload: { reason: string }) => void) | null = null
  const show = vi.fn(async () => ({ url: 'http://127.0.0.1:4567' }))
  const hide = vi.fn(async () => undefined)
  return {
    show,
    hide,
    emitFailure(payload: { reason: string }) {
      failureListener?.(payload)
    },
    api: {
      freeCanvas: { show, hide },
      on: (_event: string, listener: (payload: { reason: string }) => void) => {
        failureListener = listener
        return () => {
          failureListener = null
        }
      }
    }
  }
})

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('@renderer/composables/useApi', () => ({
  getApi: () => bridge.api,
  getErrorPayload: (error: unknown) => error
}))
vi.mock('@renderer/startup', async () => {
  const { ref } = await import('vue')
  return { startupAnimationVisible: ref(false) }
})

class ResizeObserverStub {
  observe(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 100,
    y: 50,
    left: 100,
    top: 50,
    right: 900,
    bottom: 650,
    width: 800,
    height: 600,
    toJSON: () => ({})
  } as DOMRect)
  bridge.show.mockReset()
  bridge.show.mockResolvedValue({ url: 'http://127.0.0.1:4567' })
  bridge.hide.mockReset()
  bridge.hide.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('shows the embedded view bounds, reports failures and retries', async () => {
  const wrapper = mount(FreeCanvasView)
  await flushPromises()
  expect(bridge.show).toHaveBeenCalledWith({
    bounds: { x: 100, y: 50, width: 800, height: 600 }
  })
  expect(wrapper.get('[data-testid="free-canvas-view"]').attributes('data-state')).toBe('ready')

  bridge.emitFailure({ reason: 'WORKSPACE_LOCKED' })
  await flushPromises()
  expect(wrapper.get('[data-testid="free-canvas-view"]').attributes('data-state')).toBe('error')
  expect(wrapper.text()).toContain('freeCanvas.locked')
  expect(bridge.hide).toHaveBeenCalled()

  bridge.show.mockRejectedValueOnce({ details: { reason: 'EADDRINUSE' } })
  await wrapper.get('[data-testid="free-canvas-retry"]').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('freeCanvas.port')

  bridge.show.mockResolvedValue({ url: 'http://127.0.0.1:4567' })
  await wrapper.get('[data-testid="free-canvas-retry"]').trigger('click')
  await flushPromises()
  expect(wrapper.get('[data-testid="free-canvas-view"]').attributes('data-state')).toBe('ready')

  await wrapper.unmount()
  expect(bridge.hide).toHaveBeenCalled()
})
