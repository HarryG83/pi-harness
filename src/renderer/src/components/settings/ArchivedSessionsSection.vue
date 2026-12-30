<script setup lang="ts">
/**
 * Settings → Workspace → Archived sessions.
 *
 * Archived conversations stay in the Pi session store; this page groups them
 * by the project they belong to so they can be found again, restored, or
 * opened in the workspace.
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { Archive, ArchiveArrowUp, MessageSquare, RotateCcw } from '@lucide/vue'
import Button from '@renderer/components/ui/Button.vue'
import InspectorSection from '@renderer/components/ui/InspectorSection.vue'
import Select from '@renderer/components/ui/Select.vue'
import { useSessionStore } from '@renderer/stores/sessions'
import { useWorkspaceStore } from '@renderer/stores/workspace'
import { formatRelativeTime } from '@renderer/utils/format'
import type { SessionInfo } from '@shared/types/workspace'

const { t, locale } = useI18n()
const router = useRouter()
const sessions = useSessionStore()
const workspace = useWorkspaceStore()

const ALL_PROJECTS = '__all__'
const projectFilter = ref(ALL_PROJECTS)

const allGroups = computed(() => workspace.archivedProjectGroups)
const groups = computed(() =>
  projectFilter.value === ALL_PROJECTS
    ? allGroups.value
    : allGroups.value.filter((group) => group.projectKey === projectFilter.value)
)
const totalCount = computed(() =>
  groups.value.reduce((sum, group) => sum + group.sessions.length, 0)
)
const projectOptions = computed(() => [
  {
    value: ALL_PROJECTS,
    label: t('settings.archivedSessions.filterAll', { count: allGroups.value.length })
  },
  ...allGroups.value.map((group) => ({
    value: group.projectKey,
    label: `${group.name} (${group.sessions.length})`
  }))
])

// Keep the filter valid when the selected project's archived sessions run out.
watch(allGroups, (list) => {
  if (
    projectFilter.value !== ALL_PROJECTS &&
    !list.some((group) => group.projectKey === projectFilter.value)
  ) {
    projectFilter.value = ALL_PROJECTS
  }
})

onMounted(() => {
  if (!sessions.items.length && !sessions.loading) void sessions.refresh()
  void workspace.refreshSessionBindings()
})

function sessionTitle(session: SessionInfo): string {
  return (
    session.name ||
    (session.messageCount === 0 ? t('workspace.newSession') : session.firstMessage) ||
    session.id
  )
}

function restore(sessionId: string): void {
  workspace.unarchiveSession(sessionId)
}

async function openSession(session: SessionInfo): Promise<void> {
  workspace.unarchiveSession(session.id)
  sessions.selectSession(session.id)
  workspace.ensureChatTab(session.id, sessionTitle(session).slice(0, 28))
  await router.push('/workspace')
  void workspace.restoreSessionWorkspace(session.id)
}
</script>

<template>
  <InspectorSection
    class="overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
  >
    <template #title>{{ $t('settings.archivedSessions.title') }}</template>
    <div class="border-t border-[var(--border-subtle)]">
      <p class="px-4 pt-3 text-[11.5px] leading-[16px] text-[var(--text-tertiary)]">
        {{ $t('settings.archivedSessions.hint') }}
      </p>

      <p
        v-if="!allGroups.length"
        class="px-4 py-6 text-center text-[12px] text-[var(--text-tertiary)]"
        data-testid="archived-sessions-empty"
      >
        {{ $t('settings.archivedSessions.empty') }}
      </p>

      <div v-else class="p-3" data-testid="archived-sessions-list">
        <div class="mb-2.5 flex items-center gap-2">
          <span class="shrink-0 text-[11.5px] text-[var(--text-secondary)]">
            {{ $t('settings.archivedSessions.filterLabel') }}
          </span>
          <div class="min-w-0 flex-1">
            <Select
              v-model="projectFilter"
              size="sm"
              :options="projectOptions"
              :aria-label="$t('settings.archivedSessions.filterLabel')"
              :placeholder="$t('settings.archivedSessions.filterAll', { count: allGroups.length })"
              data-testid="archived-sessions-project-filter"
            />
          </div>
        </div>
        <p class="px-1 pb-2 text-[11px] text-[var(--text-tertiary)]">
          {{ $t('settings.archivedSessions.summary', { count: totalCount, projects: groups.length }) }}
        </p>
        <div
          v-for="group in groups"
          :key="group.projectKey"
          class="mb-2.5 overflow-hidden rounded-[var(--radius-sm)] border border-[var(--border-subtle)] last:mb-0"
          :data-testid="`archived-project-${group.projectKey}`"
        >
          <div
            class="flex items-center gap-2 bg-[var(--bg-sidebar)] px-3 py-2"
            :title="group.projectRoot"
          >
            <Archive class="size-3.5 shrink-0 text-[var(--text-tertiary)]" :stroke-width="1.75" />
            <span class="min-w-0 flex-1 truncate text-[12.5px] font-medium text-[var(--text-primary)]">
              {{ group.name }}
            </span>
            <span class="shrink-0 text-[11px] text-[var(--text-tertiary)]">
              {{ $t('settings.archivedSessions.projectCount', { count: group.sessions.length }) }}
            </span>
          </div>
          <ul class="divide-y divide-[var(--border-subtle)]">
            <li
              v-for="session in group.sessions"
              :key="session.id"
              class="flex items-center gap-2 px-3 py-1.5"
              :data-testid="`archived-session-${session.id}`"
            >
              <MessageSquare
                class="size-3.5 shrink-0 text-[var(--text-tertiary)]"
                :stroke-width="1.7"
              />
              <button
                type="button"
                class="min-w-0 flex-1 truncate text-left text-[12.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                :title="sessionTitle(session)"
                @click="openSession(session)"
              >
                {{ sessionTitle(session) }}
              </button>
              <span class="shrink-0 text-[11px] text-[var(--text-tertiary)]">
                {{ formatRelativeTime(Date.parse(session.modified), String(locale)) }}
              </span>
              <Button
                variant="ghost"
                size="sm"
                :title="$t('settings.archivedSessions.restore')"
                :aria-label="`${$t('settings.archivedSessions.restore')}: ${sessionTitle(session)}`"
                :data-testid="`archived-session-restore-${session.id}`"
                @click.stop="restore(session.id)"
              >
                <ArchiveArrowUp class="size-3.5" :stroke-width="1.75" />
              </Button>
            </li>
          </ul>
        </div>
        <p class="mt-3 flex items-center gap-1.5 px-1 text-[11px] text-[var(--text-tertiary)]">
          <RotateCcw class="size-3 shrink-0" :stroke-width="1.75" />
          {{ $t('settings.archivedSessions.restoreHint') }}
        </p>
      </div>
    </div>
  </InspectorSection>
</template>
