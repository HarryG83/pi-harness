<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { LoaderCircle, RefreshCw, TriangleAlert } from '@lucide/vue'
import { getApi, getErrorPayload } from '@renderer/composables/useApi'
import { startupAnimationVisible } from '@renderer/startup'
import Button from '@renderer/components/ui/Button.vue'
import type { FreeCanvasFailureReason } from '@shared/free-canvas/schema'

const { t } = useI18n()
const container = ref<HTMLElement | null>(null)
const state = ref<'loading' | 'ready' | 'error'>('loading')
const failure = ref<FreeCanvasFailureReason>('START_FAILED')
let revision = 0
let resizeObserver: ResizeObserver | null = null
let scrollFrame = 0

function messageFor(reason: FreeCanvasFailureReason): string {
  if (reason === 'WORKSPACE_LOCKED') return t('freeCanvas.locked')
  if (reason === 'EADDRINUSE' || reason === 'INVALID_PORT') return t('freeCanvas.port')
  return t('freeCanvas.failed')
}

function readBounds(): { x: number; y: number; width: number; height: number } {
  const rect = container.value?.getBoundingClientRect()
  const left = Math.max(0, rect?.left ?? 0)
  const top = Math.max(0, rect?.top ?? 0)
  const right = Math.min(rect?.right ?? 0, window.innerWidth)
  const bottom = Math.min(rect?.bottom ?? 0, window.innerHeight)
  return {
    x: Math.round(left),
    y: Math.round(top),
    width: Math.max(0, Math.round(right - left)),
    height: Math.max(0, Math.round(bottom - top))
  }
}

async function sync(): Promise<void> {
  const version = ++revision
  const bounds = readBounds()
  if (startupAnimationVisible.value || bounds.width <= 0 || bounds.height <= 0) {
    await getApi()
      .freeCanvas.hide()
      .catch(() => undefined)
    return
  }
  try {
    await getApi().freeCanvas.show({ bounds })
    if (version !== revision) return
    state.value = 'ready'
  } catch (error) {
    if (version !== revision) return
    const details = getErrorPayload(error).details as { reason?: unknown } | undefined
    failure.value =
      typeof details?.reason === 'string'
        ? (details.reason as FreeCanvasFailureReason)
        : 'START_FAILED'
    state.value = 'error'
  }
}

function retry(): void {
  state.value = 'loading'
  void sync()
}

function onScroll(): void {
  if (scrollFrame) return
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0
    void sync()
  })
}

const unsubscribeFailure = getApi().on('free-canvas-failed', (payload) => {
  revision++
  failure.value = payload?.reason ?? 'START_FAILED'
  state.value = 'error'
  void getApi()
    .freeCanvas.hide()
    .catch(() => undefined)
})

watch(startupAnimationVisible, () => void sync())

onMounted(() => {
  resizeObserver = new ResizeObserver(() => void sync())
  if (container.value) resizeObserver.observe(container.value)
  window.addEventListener('resize', onScroll)
  window.addEventListener('scroll', onScroll, true)
  void sync()
})

onBeforeUnmount(() => {
  revision++
  resizeObserver?.disconnect()
  unsubscribeFailure()
  window.removeEventListener('resize', onScroll)
  window.removeEventListener('scroll', onScroll, true)
  cancelAnimationFrame(scrollFrame)
  void getApi()
    .freeCanvas.hide()
    .catch(() => undefined)
})
</script>

<template>
  <div
    ref="container"
    class="free-canvas-view relative h-full min-h-0 w-full overflow-hidden bg-[var(--bg-workspace)]"
    data-testid="free-canvas-view"
    :data-state="state"
  >
    <div
      v-if="state !== 'ready'"
      class="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-sm text-[var(--text-secondary)]"
      :role="state === 'error' ? 'alert' : 'status'"
    >
      <LoaderCircle v-if="state === 'loading'" class="size-6 animate-spin" aria-hidden="true" />
      <TriangleAlert v-else class="size-6" aria-hidden="true" />
      <p>{{ state === 'loading' ? t('freeCanvas.loading') : messageFor(failure) }}</p>
      <Button v-if="state === 'error'" size="sm" data-testid="free-canvas-retry" @click="retry">
        <RefreshCw class="size-3.5" aria-hidden="true" />
        {{ t('freeCanvas.retry') }}
      </Button>
    </div>
  </div>
</template>
