<script setup lang="ts">
import { computed, inject } from 'vue'
import { RotateCcw } from '@lucide/vue'
import {
  DEFAULT_NAV_HIDDEN,
  DEFAULT_NAV_ORDER,
  DEFAULT_NAV_OVERFLOW,
  normalizeNavHidden,
  normalizeNavOrder,
  normalizeNavOverflow,
  PINNED_NAV_ITEM_IDS,
  type NavItemId
} from '@shared/constants/navigation'
import Button from '@renderer/components/ui/Button.vue'
import NavOrderList from '@renderer/components/settings/NavOrderList.vue'
import { SETTINGS_DRAFT_KEY } from '@renderer/components/settings/draft-key'

const draft = inject(SETTINGS_DRAFT_KEY)!
const configurableDefaultOrder = DEFAULT_NAV_ORDER.filter((id) => !PINNED_NAV_ITEM_IDS.includes(id))

const configurableOrder = computed({
  get: () =>
    normalizeNavOrder(draft.value.navOrder).filter((id) => !PINNED_NAV_ITEM_IDS.includes(id)),
  set: (value: NavItemId[]) => {
    let index = 0
    draft.value.navOrder = normalizeNavOrder(draft.value.navOrder).map((id) =>
      PINNED_NAV_ITEM_IDS.includes(id) ? id : value[index++]!
    )
  }
})

const hiddenNavItems = computed({
  get: () => normalizeNavHidden(draft.value.navHidden),
  set: (value: NavItemId[]) => {
    draft.value.navHidden = normalizeNavHidden(value)
  }
})

const overflowNavItems = computed({
  get: () => normalizeNavOverflow(draft.value.navOverflow),
  set: (value: NavItemId[]) => {
    draft.value.navOverflow = normalizeNavOverflow(value)
  }
})

const navOrderIsDefault = computed(
  () =>
    configurableOrder.value.every((id, index) => id === configurableDefaultOrder[index]) &&
    hiddenNavItems.value.length === 0 &&
    overflowNavItems.value.length === DEFAULT_NAV_OVERFLOW.length &&
    overflowNavItems.value.every((id, index) => id === DEFAULT_NAV_OVERFLOW[index])
)

function resetNavOrder(): void {
  configurableOrder.value = [...configurableDefaultOrder]
  hiddenNavItems.value = [...DEFAULT_NAV_HIDDEN]
  overflowNavItems.value = [...DEFAULT_NAV_OVERFLOW]
}
</script>

<template>
  <section
    data-testid="nav-order-section"
    class="overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
  >
    <div class="flex items-center justify-between gap-2 px-3 py-2">
      <p class="text-[11.5px] text-[var(--text-tertiary)]">{{ $t('settings.navOrderHint') }}</p>
      <Button
        variant="ghost"
        size="sm"
        :disabled="navOrderIsDefault"
        data-testid="nav-order-reset"
        @click="resetNavOrder"
      >
        <RotateCcw class="size-3" :stroke-width="1.75" />
        {{ $t('settings.navOrderReset') }}
      </Button>
    </div>
    <NavOrderList
      v-model="configurableOrder"
      v-model:hidden="hiddenNavItems"
      v-model:overflow="overflowNavItems"
    />
  </section>
</template>
