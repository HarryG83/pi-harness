<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { CloudUpload, ExternalLink } from '@lucide/vue'
import {
  IMAGE_HOST_PROVIDERS,
  emptyImageHostSettings,
  imageHostProvider,
  imageHostSaveSchema,
  type ImageHostCredentialField,
  type ImageHostProviderField,
  type ImageHostSettings
} from '@shared/agent-settings/image-host'
import Button from '@renderer/components/ui/Button.vue'
import Input from '@renderer/components/ui/Input.vue'
import Switch from '@renderer/components/ui/Switch.vue'
import SettingsFeedback from '@renderer/features/agent-settings/SettingsFeedback.vue'
import { useSettingsAction } from '@renderer/features/agent-settings/useSettingsAction'
import { getApi } from '@renderer/composables/useApi'

const { t } = useI18n()
const { busy, error, message, run } = useSettingsAction()
const form = ref<ImageHostSettings>({ ...emptyImageHostSettings })
const inputs = ref<Partial<Record<ImageHostCredentialField, string>>>({})
const cleared = ref<Partial<Record<ImageHostCredentialField, boolean>>>({})
const revealed = ref<Partial<Record<ImageHostCredentialField, boolean>>>({})
const invalid = ref('')
const loaded = ref(false)

const provider = computed(() => imageHostProvider(form.value.provider))
const providerId = computed(() => form.value.provider)
const needsRegion = computed(() => form.value.provider !== 'qiniu-kodo')
const regionPlaceholder = computed(() =>
  form.value.provider === 'qiniu-kodo'
    ? t('settings.imageHostRegionPlaceholderQiniu')
    : t('settings.imageHostRegionPlaceholder')
)

function fillInputs(settings: ImageHostSettings) {
  const next: Partial<Record<ImageHostCredentialField, string>> = {}
  for (const field of imageHostProvider(settings.provider).fields) {
    next[field.id] = settings.values?.[field.id] ?? ''
  }
  inputs.value = next
}

/** Set while `load` adopts stored settings so the provider watcher stays quiet. */
let adoptingProvider = false

function load() {
  return run(async () => {
    adoptingProvider = true
    form.value = await getApi().agentSettings.imageHost.get()
    fillInputs(form.value)
    cleared.value = {}
    revealed.value = {}
    invalid.value = ''
    loaded.value = true
    void nextTick(() => {
      adoptingProvider = false
    })
  })
}

function openDocs(url: string) {
  void getApi().system.openExternal(url)
}

function fieldLabel(field: ImageHostCredentialField) {
  return t(`settings.imageHostFields.${field}`)
}

function credentialPlaceholder(field: ImageHostCredentialField) {
  return t('settings.imageHostCredentialPlaceholder', { field: fieldLabel(field) })
}

function toggleClear(id: ImageHostCredentialField) {
  cleared.value[id] = !cleared.value[id]
  if (cleared.value[id]) inputs.value[id] = ''
}

function isRevealed(field: ImageHostProviderField) {
  return revealed.value[field.id] ?? !field.secret
}

function toggleReveal(id: ImageHostCredentialField) {
  const field = provider.value.fields.find((entry) => entry.id === id)
  const current = field ? isRevealed(field) : Boolean(revealed.value[id])
  revealed.value[id] = !current
}

function publicDomainValid(value: string) {
  return !value || /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:\/[^\s]*)?$/.test(value)
}

function validate(): boolean {
  invalid.value = ''
  if (!form.value.bucket.trim()) invalid.value = t('settings.imageHostBucketRequired')
  else if (needsRegion.value && !form.value.region.trim())
    invalid.value = t('settings.imageHostRegionRequired')
  else if (!publicDomainValid(form.value.publicDomain.trim()))
    invalid.value = t('settings.imageHostPublicDomainInvalid')
  else if (form.value.enabled) {
    for (const field of provider.value.fields) {
      const present =
        Boolean(inputs.value[field.id]?.trim()) ||
        (form.value.hasCredentials[field.id] && !cleared.value[field.id])
      if (!present) {
        invalid.value = t('settings.imageHostCredentialsRequired')
        break
      }
    }
  }
  return !invalid.value
}

function save() {
  if (!loaded.value || !validate()) return
  const credentials: Record<string, string> = {}
  for (const field of provider.value.fields) {
    const value = inputs.value[field.id]?.trim()
    // Only a changed value is sent back; an untouched field keeps what is stored.
    if (value && value !== (form.value.values?.[field.id] ?? '')) credentials[field.id] = value
  }
  const clear = provider.value.fields
    .map((field) => field.id)
    .filter((id) => cleared.value[id] && !credentials[id] && form.value.hasCredentials[id])
  const input = {
    enabled: form.value.enabled,
    provider: form.value.provider,
    bucket: form.value.bucket.trim(),
    ...(form.value.region.trim() ? { region: form.value.region.trim() } : {}),
    ...(form.value.pathPrefix.trim() ? { pathPrefix: form.value.pathPrefix.trim() } : {}),
    ...(form.value.publicDomain.trim() ? { publicDomain: form.value.publicDomain.trim() } : {}),
    ...(Object.keys(credentials).length ? { credentials } : {}),
    ...(clear.length ? { clear } : {})
  }
  const parsed = imageHostSaveSchema.safeParse(input)
  if (!parsed.success) {
    invalid.value = t('settings.imageHostCredentialsRequired')
    return
  }
  run(async () => {
    form.value = await getApi().agentSettings.imageHost.save(parsed.data)
    fillInputs(form.value)
    cleared.value = {}
    revealed.value = {}
  }, true)
}

// Switching provider changes the credential fields; values belong to the old one.
watch(
  () => form.value.provider,
  (next, previous) => {
    if (next === previous || adoptingProvider) return
    inputs.value = {}
    cleared.value = {}
    revealed.value = {}
    invalid.value = ''
  }
)

onMounted(load)
</script>

<template>
  <div data-testid="image-host-settings" class="feature-stack">
    <SettingsFeedback :busy="busy" :error="error || invalid" :message="message" />
    <Button v-if="!loaded && !busy" @click="load">{{ t('agentSettings.retry') }}</Button>
    <form v-if="loaded" class="feature-card" @submit.prevent="save">
      <header class="flex items-start gap-3">
        <CloudUpload class="mt-0.5 size-5 shrink-0 text-[var(--text-tertiary)]" :stroke-width="1.5" />
        <div class="min-w-0 flex-1">
          <h2>{{ t('settings.imageHost') }}</h2>
          <p class="feature-hint">{{ t(`settings.imageHostProviders.${providerId}.description`) }}</p>
          <p class="feature-hint">{{ t(`settings.imageHostProviders.${providerId}.note`) }}</p>
        </div>
        <Switch
          v-model="form.enabled"
          :label="t('settings.imageHostEnabled')"
          :disabled="busy"
          data-testid="image-host-enabled"
        />
      </header>

      <fieldset :disabled="busy" class="feature-stack mt-4">
        <div class="feature-grid">
          <label class="feature-field"
            >{{ t('settings.imageHostProvider') }}
            <select v-model="form.provider" class="feature-input" data-testid="image-host-provider">
              <option v-for="entry in IMAGE_HOST_PROVIDERS" :key="entry.id" :value="entry.id">
                {{ t(`settings.imageHostProviders.${entry.id}.name`) }}
              </option>
            </select>
          </label>
          <Input
            v-model="form.bucket"
            :label="t('settings.imageHostBucket')"
            :placeholder="t('settings.imageHostBucketPlaceholder')"
            mono
            data-testid="image-host-bucket"
          />
          <Input
            v-model="form.region"
            :label="t('settings.imageHostRegion')"
            :placeholder="regionPlaceholder"
            mono
            data-testid="image-host-region"
          />
          <Input
            v-model="form.pathPrefix"
            :label="t('settings.imageHostPathPrefix')"
            :placeholder="t('settings.imageHostPathPrefixPlaceholder')"
            :hint="t('settings.imageHostPathPrefixHint')"
            mono
            data-testid="image-host-prefix"
          />
          <Input
            v-model="form.publicDomain"
            :label="t('settings.imageHostPublicDomain')"
            :placeholder="t('settings.imageHostPublicDomainPlaceholder')"
            :hint="t('settings.imageHostPublicDomainHint')"
            mono
            data-testid="image-host-domain"
          />
        </div>

        <h3 class="text-xs font-semibold text-[var(--text-secondary)]">
          {{ t('settings.imageHostCredentials') }}
        </h3>
        <div class="feature-grid">
          <div v-for="field in provider.fields" :key="field.id" class="feature-field">
            <label
              :for="`image-host-credential-input-${field.id}`"
              class="text-[11.5px] font-medium text-[var(--text-secondary)]"
              >{{ fieldLabel(field.id) }}</label
            >
            <div class="flex items-center gap-2">
              <div class="min-w-0 flex-1">
                <Input
                  :id="`image-host-credential-input-${field.id}`"
                  v-model="inputs[field.id]"
                  :placeholder="credentialPlaceholder(field.id)"
                  :revealable="true"
                  :revealed="isRevealed(field)"
                  :reveal-label="t('settings.imageHostReveal', { field: fieldLabel(field.id) })"
                  :hide-label="t('settings.imageHostHide', { field: fieldLabel(field.id) })"
                  autocomplete="off"
                  spellcheck="false"
                  mono
                  :data-testid="`image-host-credential-${field.id}`"
                  @reveal-toggle="toggleReveal(field.id)"
                />
              </div>
              <Button
                v-if="form.hasCredentials[field.id]"
                type="button"
                size="sm"
                class="shrink-0"
                :aria-pressed="Boolean(cleared[field.id])"
                :data-testid="`image-host-clear-${field.id}`"
                @click="toggleClear(field.id)"
                >{{
                  cleared[field.id]
                    ? t('settings.imageHostClearCredentialCancel')
                    : t('settings.imageHostClearCredential', { field: fieldLabel(field.id) })
                }}</Button
              >
            </div>
          </div>
        </div>
      </fieldset>

      <div class="image-host-actions mt-4">
        <Button
          type="submit"
          variant="primary"
          :disabled="busy"
          :aria-label="t('settings.imageHostSave')"
          >{{ t('agentSettings.save') }}</Button
        >
        <Button type="button" :disabled="busy" @click="load">{{
          t('agentSettings.reload')
        }}</Button>
        <Button
          type="button"
          size="sm"
          :aria-label="`${t('settings.imageHostDocs')} ${providerId}`"
          @click="openDocs(provider.docs)"
          ><ExternalLink class="size-3.5" />{{ t('settings.imageHostDocs') }}</Button
        >
      </div>
    </form>
    <p class="feature-hint">{{ t('settings.imageHostPrivacy') }}</p>
  </div>
</template>

<style scoped>
.image-host-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
</style>
