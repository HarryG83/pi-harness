<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatDateTime } from '@renderer/utils/format'

/**
 * Model and generation time that belong to the media above them. Both
 * studios render the same line so a generated image and a generated video
 * can be traced back to the model that produced them.
 */
const props = defineProps<{
  modelId: string
  createdAt: number
  /** Accessible name of the timestamp, e.g. "Generated at". */
  timeLabel: string
}>()

const { locale } = useI18n()
const stamp = computed(() => formatDateTime(props.createdAt, locale.value))
const dateTime = computed(() => new Date(props.createdAt).toISOString())
</script>

<template>
  <span class="media-meta" data-testid="media-generation-meta">
    <span class="media-meta__model" :title="modelId">{{ modelId }}</span>
    <time class="media-meta__time" :datetime="dateTime" :title="timeLabel">{{ stamp }}</time>
  </span>
</template>

<style scoped>
.media-meta {
  display: flex;
  min-width: 0;
  flex: 1 1 auto;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  line-height: 1.4;
}
.media-meta__model {
  overflow: hidden;
  min-width: 0;
  color: var(--text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.media-meta__time {
  flex-shrink: 0;
  color: var(--text-tertiary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
</style>
