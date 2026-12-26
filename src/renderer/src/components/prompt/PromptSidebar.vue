<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Search, Trash2, Wand2, X } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import EmptyState from '@renderer/components/ui/EmptyState.vue'
import { usePromptStudio } from '@renderer/features/prompt-studio/store'
import type { PromptHistoryEntry } from '@renderer/features/prompt-studio/history'

/**
 * Prompt left panel: only the generated prompt history. Images and videos keep
 * their own sessions and projects in the media panel.
 */
const { t } = useI18n()
const promptStudio = usePromptStudio()

const query = ref('')

const historyEntries = computed(() =>
  promptStudio.historyEntries.filter((entry) => {
    const search = query.value.trim().toLowerCase()
    if (!search) return true
    return (
      entry.description.toLowerCase().includes(search) ||
      entry.result.prompt.toLowerCase().includes(search)
    )
  })
)

onMounted(() => void promptStudio.loadHistory())

function restoreHistory(entry: PromptHistoryEntry): void {
  void promptStudio.restoreHistory(entry)
}

function clearHistory(): void {
  void promptStudio.clearHistory()
}

function historyTitle(entry: PromptHistoryEntry): string {
  return entry.description.trim() || entry.result.prompt.trim() || t('mediaSidebar.historyUntitled')
}

function historyTime(entry: PromptHistoryEntry): string {
  return new Date(entry.createdAt).toLocaleString()
}
</script>

<template>
  <aside
    data-testid="prompt-sidebar"
    class="prompt-sidebar flex w-[260px] shrink-0 flex-col bg-[var(--bg-sidebar)]"
  >
    <div class="shrink-0 px-2 pb-2 pt-3">
      <label class="prompt-sidebar__search">
        <Search class="size-3.5 shrink-0" :stroke-width="1.75" aria-hidden="true" />
        <input
          v-model="query"
          type="search"
          :placeholder="$t('mediaSidebar.search')"
          :aria-label="$t('mediaSidebar.search')"
          data-testid="prompt-sidebar-search"
        />
      </label>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto px-2 py-2">
      <section data-testid="media-history-section">
        <div class="prompt-sidebar__heading-row">
          <p class="prompt-sidebar__heading">{{ $t('mediaSidebar.history') }}</p>
          <button
            v-if="historyEntries.length"
            type="button"
            class="prompt-sidebar__heading-action"
            data-testid="media-history-clear"
            :title="$t('mediaSidebar.historyClear')"
            :aria-label="$t('mediaSidebar.historyClear')"
            @click="clearHistory"
          >
            <Trash2 class="size-3.5" :stroke-width="1.75" aria-hidden="true" />
            <span>{{ $t('mediaSidebar.historyClearAction') }}</span>
          </button>
        </div>
        <EmptyState
          v-if="!historyEntries.length"
          :title="$t('mediaSidebar.noHistory')"
          :description="$t('mediaSidebar.historyHint')"
          :icon="Wand2"
        />
        <div
          v-for="entry in historyEntries"
          :key="entry.id"
          class="prompt-sidebar__history"
          :class="promptStudio.activeHistoryId === entry.id ? 'is-active' : ''"
          :data-testid="`media-history-row-${entry.id}`"
        >
          <button
            type="button"
            class="prompt-sidebar__history-open"
            :title="historyTitle(entry)"
            @click="restoreHistory(entry)"
          >
            <Wand2 class="size-3.5 shrink-0" :stroke-width="1.7" aria-hidden="true" />
            <span class="min-w-0 flex-1">
              <span class="prompt-sidebar__history-title">{{ historyTitle(entry) }}</span>
              <span class="prompt-sidebar__history-meta">{{ historyTime(entry) }}</span>
            </span>
          </button>
          <button
            type="button"
            class="prompt-sidebar__remove"
            :title="$t('mediaSidebar.historyRemove')"
            :aria-label="$t('mediaSidebar.historyRemove')"
            @click="promptStudio.removeHistory(entry.id)"
          >
            <X class="size-3.5" :stroke-width="1.75" />
          </button>
        </div>
      </section>
    </div>
  </aside>
</template>

<style scoped>
.prompt-sidebar {
  border-right: 1px solid var(--border-subtle);
}
.prompt-sidebar__search {
  display: flex;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  width: 100%;
  height: 30px;
  padding: 0 8px;
  border-radius: 8px;
  background: var(--bg-hover);
  color: var(--text-tertiary);
}
.prompt-sidebar__search input {
  min-width: 0;
  flex: 1;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  font-size: 12.5px;
  outline: none;
}
.prompt-sidebar__search input::-webkit-search-cancel-button {
  display: none;
}
.prompt-sidebar__heading {
  margin: 0 0 6px;
  padding: 0 8px;
  color: var(--text-tertiary);
  font-size: 11px;
  font-weight: 500;
}
/* Heading plus its one action: the action sits after the label, never beside the list. */
.prompt-sidebar__heading-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 20px;
}
.prompt-sidebar__heading-row .prompt-sidebar__heading {
  margin: 0;
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.prompt-sidebar__heading-action {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 3px;
  min-height: 20px;
  margin-left: auto;
  margin-bottom: 6px;
  padding: 0 6px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-tertiary);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  transition:
    color var(--motion-fast) var(--ease-out),
    background var(--motion-fast) var(--ease-out);
}
.prompt-sidebar__heading-action:hover {
  color: var(--text-primary);
  background: var(--bg-hover);
}
.prompt-sidebar__heading-action:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}
.prompt-sidebar__history {
  display: flex;
  align-items: flex-start;
  gap: 2px;
  margin-bottom: 2px;
  padding: 2px;
  border-radius: var(--radius-sm);
}
.prompt-sidebar__history:hover {
  background: var(--bg-hover);
}
.prompt-sidebar__history.is-active {
  background: var(--bg-hover);
}
.prompt-sidebar__history-open {
  display: flex;
  min-width: 0;
  flex: 1;
  align-items: flex-start;
  gap: 6px;
  padding: 4px 6px;
  color: var(--text-secondary);
  text-align: left;
}
.prompt-sidebar__history-title {
  display: block;
  overflow: hidden;
  color: var(--text-primary);
  font-size: 12.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.prompt-sidebar__history-meta {
  display: block;
  margin-top: 2px;
  color: var(--text-tertiary);
  font-size: 10.5px;
}
.prompt-sidebar__remove {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  margin-top: 2px;
  border-radius: 6px;
  color: var(--text-tertiary);
  opacity: 0;
}
.prompt-sidebar__history:hover .prompt-sidebar__remove,
.prompt-sidebar__remove:focus-visible {
  opacity: 1;
}
.prompt-sidebar__remove:hover {
  background: var(--bg-surface);
  color: var(--danger);
}
</style>
