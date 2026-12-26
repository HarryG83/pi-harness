<script setup lang="ts">
import RuntimeSettingsSection from './RuntimeSettingsSection.vue'
import { computed, inject, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import Input from '@renderer/components/ui/Input.vue'
import Select from '@renderer/components/ui/Select.vue'
import InspectorSection from '@renderer/components/ui/InspectorSection.vue'
import { SETTINGS_DRAFT_KEY } from '@renderer/components/settings/draft-key'
import { useModelsStore } from '@renderer/stores/models'
import { isImageStudioModel } from '@shared/models/image-model'
import { isVideoStudioModel } from '@shared/models/video-model'

const draft = inject(SETTINGS_DRAFT_KEY)!
const models = useModelsStore()
const { t } = useI18n()
onMounted(() => {
  if (!models.items.length) void models.fetchList()
})
const emptyMedia = () => ({
  videoFolder: '',
  imageFolder: '',
  defaultImageModel: '',
  defaultVideoModel: ''
})

const manualConfigDir = computed({
  get: () => draft.value.manualConfigDir ?? '',
  set: (v: string) => {
    draft.value.manualConfigDir = v.trim() || null
  }
})

const videoFolder = computed({
  get: () => draft.value.media?.videoFolder ?? '',
  set: (v: string) => {
    draft.value.media = {
      ...emptyMedia(),
      ...draft.value.media,
      videoFolder: v.trim()
    }
  }
})

const imageFolder = computed({
  get: () => draft.value.media?.imageFolder ?? '',
  set: (v: string) => {
    draft.value.media = {
      ...emptyMedia(),
      ...draft.value.media,
      imageFolder: v.trim()
    }
  }
})

const defaultImageModel = computed({
  get: () => draft.value.media?.defaultImageModel ?? '',
  set: (v: string) => {
    draft.value.media = {
      ...emptyMedia(),
      ...draft.value.media,
      defaultImageModel: v
    }
  }
})

const defaultVideoModel = computed({
  get: () => draft.value.media?.defaultVideoModel ?? '',
  set: (v: string) => {
    draft.value.media = {
      ...emptyMedia(),
      ...draft.value.media,
      defaultVideoModel: v
    }
  }
})

function modelOptions(filter: (model: (typeof models.items)[number]) => boolean) {
  return [
    { value: '', label: t('settings.defaultModelAuto') },
    ...models.items
      .filter(filter)
      .map((model) => ({ value: model.id, label: model.displayName || model.modelId }))
  ]
}

const defaultImageOptions = computed(() => modelOptions((model) => isImageStudioModel(model)))
const defaultVideoOptions = computed(() => modelOptions((model) => isVideoStudioModel(model)))
</script>

<template>
  <InspectorSection
    class="overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
  >
    <div class="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
      <RuntimeSettingsSection />
      <Input
        v-model="manualConfigDir"
        :label="$t('settings.configDir')"
        :hint="$t('settings.configDirHint')"
        placeholder="~/.pi/agent"
        layout="row"
        mono
      />
      <Input
        v-model="videoFolder"
        :label="$t('settings.videoFolder')"
        :hint="$t('settings.videoFolderHint')"
        placeholder="generate/video"
        layout="row"
        mono
        data-testid="settings-video-folder"
      />
      <Input
        v-model="imageFolder"
        :label="$t('settings.imageFolder')"
        :hint="$t('settings.imageFolderHint')"
        placeholder="generate/image"
        layout="row"
        mono
        data-testid="settings-image-folder"
      />
      <div class="grid gap-3 p-3 sm:grid-cols-2">
        <Select
          v-model="defaultImageModel"
          :label="$t('settings.defaultImageModel')"
          :hint="$t('settings.defaultModelHint')"
          :options="defaultImageOptions"
          size="sm"
          data-testid="settings-default-image-model"
        />
        <Select
          v-model="defaultVideoModel"
          :label="$t('settings.defaultVideoModel')"
          :hint="$t('settings.defaultModelHint')"
          :options="defaultVideoOptions"
          size="sm"
          data-testid="settings-default-video-model"
        />
      </div>
    </div>
  </InspectorSection>
</template>
