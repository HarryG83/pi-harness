<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Eye, EyeOff, GripVertical, MoreHorizontal } from '@lucide/vue'
import {
  moveNavItem,
  NAV_ITEM_IDS,
  PINNED_NAV_ITEM_IDS,
  type NavItemId
} from '@shared/constants/navigation'

const order = defineModel<NavItemId[]>({ required: true })
const hidden = defineModel<NavItemId[]>('hidden', { default: () => [] })
const overflow = defineModel<NavItemId[]>('overflow', { default: () => [] })
const { t } = useI18n()
const label = (id: NavItemId): string => t(id === 'ai-sessions' ? 'nav.aiSessions' : `nav.${id}`)

const dragging = ref<number | null>(null)
const over = ref<number | null>(null)

function isHidden(id: NavItemId): boolean {
  return hidden.value.includes(id)
}

function toggleHidden(id: NavItemId): void {
  const next = new Set(hidden.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  hidden.value = NAV_ITEM_IDS.filter((item) => next.has(item))
}

function inOverflow(id: NavItemId): boolean {
  return overflow.value.includes(id)
}

function toggleOverflow(id: NavItemId): void {
  const next = new Set(overflow.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  overflow.value = order.value.filter((item) => next.has(item))
}

function onDragStart(event: DragEvent, index: number): void {
  dragging.value = index
  over.value = index
  if (!event.dataTransfer) return
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', String(index))
}

function onDragOver(event: DragEvent, index: number): void {
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  over.value = index
}

function onDrop(event: DragEvent, index: number): void {
  event.preventDefault()
  const from = dragging.value
  dragging.value = null
  over.value = null
  if (from == null) return
  order.value = moveNavItem(order.value, from, index)
}

function onDragEnd(): void {
  dragging.value = null
  over.value = null
}

function onKeydown(event: KeyboardEvent, index: number): void {
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    order.value = moveNavItem(order.value, index, index - 1)
    return
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    order.value = moveNavItem(order.value, index, index + 1)
  }
}
</script>

<template>
  <ol
    data-testid="nav-order-list"
    class="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]"
  >
    <li
      v-for="(id, index) in order"
      :key="id"
      data-testid="nav-order-item"
      :data-nav-id="id"
      :data-hidden="isHidden(id) ? 'true' : 'false'"
      :data-overflow="inOverflow(id) ? 'true' : 'false'"
      draggable="true"
      tabindex="0"
      :aria-label="label(id)"
      :aria-grabbed="dragging === index"
      class="no-drag flex cursor-grab items-center gap-2 px-3 py-[7px] min-h-[30px] text-[12px] text-[var(--text-primary)] outline-none select-none transition-colors duration-[var(--motion-fast)] ease-[var(--ease-out)] focus-visible:shadow-[var(--focus-ring)]"
      :class="
        dragging === index
          ? 'bg-[var(--bg-hover)] opacity-55'
          : over === index && dragging !== null
            ? 'bg-[var(--accent-tint)]'
            : 'hover:bg-[var(--bg-hover)]'
      "
      @dragstart="onDragStart($event, index)"
      @dragover="onDragOver($event, index)"
      @drop="onDrop($event, index)"
      @dragend="onDragEnd"
      @keydown="onKeydown($event, index)"
    >
      <GripVertical
        class="size-3.5 shrink-0 text-[var(--text-tertiary)]"
        :stroke-width="1.75"
        aria-hidden="true"
      />
      <span
        class="w-4 shrink-0 text-center font-[family-name:var(--font-mono)] text-[10.5px] text-[var(--text-tertiary)]"
      >
        {{ index + 1 }}
      </span>
      <span
        class="min-w-0 flex-1 truncate"
        :class="isHidden(id) ? 'text-[var(--text-tertiary)] line-through' : ''"
      >
        {{ label(id) }}
      </span>
      <button
        v-if="!PINNED_NAV_ITEM_IDS.includes(id)"
        type="button"
        draggable="false"
        data-testid="nav-overflow-toggle"
        class="flex size-6 shrink-0 items-center justify-center rounded-md outline-none hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:shadow-[var(--focus-ring)]"
        :class="
          inOverflow(id)
            ? 'bg-[var(--accent-tint)] text-[var(--accent)]'
            : 'text-[var(--text-tertiary)]'
        "
        :aria-label="`${inOverflow(id) ? t('settings.navOverflowOff') : t('settings.navOverflowOn')}: ${label(id)}`"
        :aria-pressed="inOverflow(id)"
        @click.stop="toggleOverflow(id)"
        @dragstart.stop.prevent
      >
        <MoreHorizontal class="size-3.5" :stroke-width="1.75" aria-hidden="true" />
      </button>
      <button
        v-if="!PINNED_NAV_ITEM_IDS.includes(id)"
        type="button"
        draggable="false"
        data-testid="nav-visibility-toggle"
        class="flex size-6 shrink-0 items-center justify-center rounded-md text-[var(--text-tertiary)] outline-none hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:shadow-[var(--focus-ring)]"
        :aria-label="`${isHidden(id) ? t('settings.navShow') : t('settings.navHide')}: ${label(id)}`"
        :aria-pressed="isHidden(id)"
        @click.stop="toggleHidden(id)"
        @dragstart.stop.prevent
      >
        <EyeOff v-if="isHidden(id)" class="size-3.5" :stroke-width="1.75" aria-hidden="true" />
        <Eye v-else class="size-3.5" :stroke-width="1.75" aria-hidden="true" />
      </button>
    </li>
  </ol>
</template>
