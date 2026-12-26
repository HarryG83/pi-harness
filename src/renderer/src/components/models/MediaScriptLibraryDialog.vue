<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import Dialog from '@renderer/components/ui/Dialog.vue'
import Button from '@renderer/components/ui/Button.vue'
import Input from '@renderer/components/ui/Input.vue'
import Select from '@renderer/components/ui/Select.vue'
import { getApi, getErrorMessage } from '@renderer/composables/useApi'
import { findMediaScript, type MediaCallScript, type MediaScriptDirectory } from '@shared/media-scripts'

const props = defineProps<{
  directory: MediaScriptDirectory
  hiddenBuiltinIds: string[]
}>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ 'update:directory': [directory: MediaScriptDirectory] }>()
const { t } = useI18n()

const capabilityOptions = computed(() => [
  { value: 'image', label: t('models.flagImage') },
  { value: 'video', label: t('models.flagVideo') }
])

/** `null` = list view; otherwise the draft editor. */
const draft = ref<MediaCallScript | null>(null)
/** Editing a builtin script saves a copy under a new id, never the builtin id. */
const savingCopy = ref(false)
const saving = ref(false)

watch(open, (value) => {
  if (!value) {
    draft.value = null
    savingCopy.value = false
  }
})

const customIds = computed(() => new Set(props.directory.customIds))

function startNew(): void {
  savingCopy.value = false
  draft.value = {
    id: `custom-${crypto.randomUUID().slice(0, 8)}`,
    name: '',
    description: '',
    capability: 'image',
    source: ''
  }
}

function startEdit(script: MediaCallScript): void {
  const builtin = Boolean(findMediaScript(script.id))
  savingCopy.value = builtin
  draft.value = builtin
    ? { ...script, id: `${script.id}-copy` }
    : { ...script }
}

function validDraft(): boolean {
  return Boolean(draft.value?.id.trim() && draft.value.name.trim() && draft.value.source.trim())
}

async function save(): Promise<void> {
  if (!draft.value || !validDraft() || saving.value) return
  saving.value = true
  try {
    const directory = await getApi().media.saveScript({
      id: draft.value.id.trim(),
      name: draft.value.name.trim(),
      description: draft.value.description.trim(),
      capability: draft.value.capability,
      source: draft.value.source
    })
    emit('update:directory', directory)
    draft.value = null
    savingCopy.value = false
    toast.success(t('models.scriptSaved'))
  } catch (error) {
    toast.error(getErrorMessage(error))
  } finally {
    saving.value = false
  }
}

async function remove(script: MediaCallScript): Promise<void> {
  try {
    emit('update:directory', await getApi().media.removeScript(script.id))
  } catch (error) {
    toast.error(getErrorMessage(error))
  }
}

async function restore(id: string): Promise<void> {
  try {
    emit('update:directory', await getApi().media.restoreScript(id))
  } catch (error) {
    toast.error(getErrorMessage(error))
  }
}
</script>

<template>
  <Dialog v-model:open="open" :title="t('models.scriptLibrary')" wide>
    <div class="space-y-3" data-testid="media-script-library">
      <template v-if="!draft">
        <div class="flex items-center justify-between gap-2">
          <p class="text-[11px] text-[var(--text-tertiary)]">{{ t('models.scriptLibraryHint') }}</p>
          <Button size="sm" data-testid="media-script-new" @click="startNew">
            {{ t('models.scriptNew') }}
          </Button>
        </div>
        <div class="max-h-[52vh] space-y-1.5 overflow-auto pr-1">
          <div
            v-for="script in directory.scripts"
            :key="script.id"
            class="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
            :data-testid="'media-script-row-' + script.id"
          >
            <div class="min-w-0 flex-1 space-y-0.5">
              <div class="flex items-center gap-1.5 text-[12px] text-[var(--text-primary)]">
                <span class="truncate font-medium">{{ script.name }}</span>
                <span class="shrink-0 rounded border border-[var(--border-subtle)] px-1 text-[10px] text-[var(--text-tertiary)]">
                  {{ script.capability === 'image' ? t('models.flagImage') : t('models.flagVideo') }}
                </span>
                <span class="shrink-0 font-[family-name:var(--font-mono)] text-[10px] text-[var(--text-tertiary)]">
                  {{ script.id }}
                </span>
                <span
                  v-if="customIds.has(script.id)"
                  class="shrink-0 rounded bg-[var(--accent-tint)] px-1 text-[10px] text-[var(--accent)]"
                >
                  {{ t('models.scriptCustom') }}
                </span>
              </div>
              <p v-if="script.description" class="text-[10.5px] text-[var(--text-tertiary)]">
                {{ script.description }}
              </p>
            </div>
            <div class="flex shrink-0 items-center gap-1">
              <Button
                size="sm"
                variant="ghost"
                :data-testid="'media-script-edit-' + script.id"
                @click="startEdit(script)"
              >
                {{ customIds.has(script.id) ? t('common.edit') : t('models.scriptCopy') }}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                :data-testid="'media-script-remove-' + script.id"
                @click="remove(script)"
              >
                {{ customIds.has(script.id) ? t('common.delete') : t('models.scriptHide') }}
              </Button>
            </div>
          </div>
        </div>
        <div v-if="hiddenBuiltinIds.length" class="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
          <p class="text-[10.5px] text-[var(--text-tertiary)]">{{ t('models.scriptHidden') }}</p>
          <div
            v-for="id in hiddenBuiltinIds"
            :key="id"
            class="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1"
          >
            <span class="min-w-0 flex-1 truncate font-[family-name:var(--font-mono)] text-[11px] text-[var(--text-tertiary)]">
              {{ id }}
            </span>
            <Button size="sm" variant="ghost" :data-testid="'media-script-restore-' + id" @click="restore(id)">
              {{ t('models.scriptRestore') }}
            </Button>
          </div>
        </div>
      </template>

      <div v-else class="space-y-2.5" data-testid="media-script-editor">
        <p class="text-[12px] font-medium text-[var(--text-primary)]">
          {{ savingCopy ? t('models.scriptCopy') : draft.id && customIds.has(draft.id) ? t('models.scriptEdit') : t('models.scriptNew') }}
        </p>
        <div class="grid grid-cols-2 gap-2">
          <Input v-model="draft.id" :label="t('models.scriptId')" :disabled="customIds.has(draft.id) && !savingCopy" mono data-testid="media-script-editor-id" />
          <Select v-model="draft.capability" :label="t('models.scriptCapability')" :options="capabilityOptions" data-testid="media-script-editor-capability" size="sm" />
          <Input v-model="draft.name" :label="t('models.scriptName')" data-testid="media-script-editor-name" />
          <Input v-model="draft.description" :label="t('models.scriptDescription')" data-testid="media-script-editor-description" />
        </div>
        <label class="block space-y-1">
          <span class="text-[11.5px] text-[var(--text-secondary)]">{{ t('models.scriptSource') }}</span>
          <textarea
            v-model="draft.source"
            rows="14"
            spellcheck="false"
            data-testid="media-script-editor-source"
            class="w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 font-[family-name:var(--font-mono)] text-[11px] text-[var(--text-primary)]"
          />
        </label>
        <div class="flex justify-end gap-2">
          <Button size="sm" variant="ghost" data-testid="media-script-cancel" @click="draft = null">
            {{ t('common.cancel') }}
          </Button>
          <Button size="sm" :disabled="!validDraft() || saving" data-testid="media-script-save" @click="save">
            {{ t('common.save') }}
          </Button>
        </div>
      </div>
    </div>
  </Dialog>
</template>
