<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ExternalLink, Globe } from '@lucide/vue'
import { getApi } from '@renderer/composables/useApi'
import type {
  WebSearchProviderId,
  WebSearchSaveInput,
  WebSearchSettings
} from '@shared/agent-settings/web-search'
import {
  MAX_WEB_SEARCH_RESULT_COUNT,
  WEB_SEARCH_PROVIDERS,
  WEB_SEARCH_SYNTAX_OPERATORS,
  webSearchProvider,
  webSearchSaveSchema
} from '@shared/agent-settings/web-search'
import Badge from '@renderer/components/ui/Badge.vue'
import Button from '@renderer/components/ui/Button.vue'
import Switch from '@renderer/components/ui/Switch.vue'
import SettingsFeedback from './SettingsFeedback.vue'
import { useSettingsAction } from './useSettingsAction'

const { t } = useI18n()
const { busy, error, message, run } = useSettingsAction()
const form = ref<WebSearchSettings | null>(null)
const keys = ref<Partial<Record<WebSearchProviderId, string>>>({})
const cleared = ref<Partial<Record<WebSearchProviderId, boolean>>>({})
const invalid = ref('')

const providers = WEB_SEARCH_PROVIDERS
const tone = {
  stable: 'success',
  reachable: 'default',
  overseas: 'warning'
} as const

function load() {
  return run(async () => {
    const settings = await getApi().agentSettings.webSearch.get()
    form.value = structuredClone(settings)
    keys.value = {}
    cleared.value = {}
    invalid.value = ''
  })
}

function openDocs(url: string) {
  void getApi().system.openExternal(url)
}

function toggle(id: WebSearchProviderId, value: boolean) {
  if (!form.value) return
  form.value.providers[id].enabled = value
}

function keyPlaceholder(id: WebSearchProviderId, env: string) {
  const source = form.value?.providers[id].keySource
  if (source === 'provider') return t('agentSettings.webSearchKeyFromProvider')
  if (source === 'stored') return t('agentSettings.webSearchKeySaved')
  return t('agentSettings.webSearchKeyPlaceholder', { env })
}

const endpointInvalid = (value: string) => {
  try {
    const url = new URL(value)
    return (
      url.protocol !== 'https:' ||
      Boolean(url.username || url.password || url.hash) ||
      value.endsWith('?')
    )
  } catch {
    return true
  }
}

function providerName(id: WebSearchProviderId) {
  return t(`agentSettings.webSearchProviders.${id}.name`)
}

/** Defaults card: provider choice, result count and page text only. */
function saveDefaults() {
  if (!form.value) return
  const input: WebSearchSaveInput = {
    defaultProvider: form.value.defaultProvider,
    resultCount: form.value.resultCount,
    fetchContent: form.value.fetchContent,
    providers: {}
  }
  invalid.value = ''
  run(async () => {
    const parsed = webSearchSaveSchema.safeParse(input)
    if (!parsed.success) {
      invalid.value = t('agentSettings.webSearchEndpointInvalid')
      return
    }
    const saved = await getApi().agentSettings.webSearch.save(parsed.data)
    form.value!.defaultProvider = saved.defaultProvider
    form.value!.resultCount = saved.resultCount
    form.value!.fetchContent = saved.fetchContent
  }, true)
}

/** A provider card saves only its own entry; the defaults stay as shown. */
function saveProvider(id: WebSearchProviderId) {
  if (!form.value) return
  const provider = webSearchProvider(id)
  const state = form.value.providers[id]
  if (state.enabled && provider.requiresKey && !keys.value[id] && state.keySource === 'none') {
    invalid.value = t('agentSettings.webSearchKeyRequired', { provider: providerName(id) })
    return
  }
  const endpoint = state.endpoint && state.endpoint !== provider.endpoint ? state.endpoint : ''
  if (endpoint && endpointInvalid(endpoint)) {
    invalid.value = t('agentSettings.webSearchEndpointInvalid')
    return
  }
  const input: WebSearchSaveInput = {
    defaultProvider: form.value.defaultProvider,
    resultCount: form.value.resultCount,
    fetchContent: form.value.fetchContent,
    providers: {
      [id]: {
        enabled: state.enabled,
        ...(endpoint ? { endpoint } : {}),
        ...(keys.value[id] ? { apiKey: keys.value[id] } : {}),
        ...(cleared.value[id] ? { clearKey: true } : {})
      }
    }
  }
  invalid.value = ''
  run(async () => {
    const parsed = webSearchSaveSchema.safeParse(input)
    if (!parsed.success) {
      invalid.value = t('agentSettings.webSearchEndpointInvalid')
      return
    }
    const saved = await getApi().agentSettings.webSearch.save(parsed.data)
    form.value!.providers[id] = saved.providers[id]
    form.value!.defaultProvider = saved.defaultProvider
    form.value!.resultCount = saved.resultCount
    form.value!.fetchContent = saved.fetchContent
    delete keys.value[id]
    delete cleared.value[id]
  }, true)
}

onMounted(load)
</script>
<template>
  <div class="feature-stack">
    <SettingsFeedback :busy="busy" :error="error || invalid" :message="message" />
    <Button v-if="!form && !busy" @click="load">{{ t('agentSettings.retry') }}</Button>
    <template v-if="form">
      <form class="feature-card" @submit.prevent="saveDefaults">
        <h2>{{ t('agentSettings.webSearchDefaults') }}</h2>
        <fieldset :disabled="busy" class="feature-stack">
          <div class="feature-grid">
            <label class="feature-field"
              >{{ t('agentSettings.webSearchDefault')
              }}<select v-model="form.defaultProvider" class="feature-input">
                <option v-for="provider in providers" :key="provider.id" :value="provider.id">
                  {{ t(`agentSettings.webSearchProviders.${provider.id}.name`) }}
                </option>
              </select></label
            >
            <label class="feature-field"
              >{{ t('agentSettings.webSearchResultCount')
              }}<input
                v-model.number="form.resultCount"
                class="feature-input"
                type="number"
                min="1"
                :max="MAX_WEB_SEARCH_RESULT_COUNT"
                required
            /></label>
          </div>
          <div class="feature-row">
            <div>
              <span>{{ t('agentSettings.webSearchFetchContent') }}</span>
              <p class="feature-hint">{{ t('agentSettings.webSearchFetchContentHint') }}</p>
            </div>
            <Switch
              v-model="form.fetchContent"
              :label="t('agentSettings.webSearchFetchContent')"
              :disabled="busy"
            />
          </div>
        </fieldset>
        <div class="feature-actions mt-4">
          <Button
            type="submit"
            variant="primary"
            :disabled="busy"
            :aria-label="t('agentSettings.webSearchSaveDefaults')"
            >{{ t('agentSettings.save') }}</Button
          ><Button :disabled="busy" @click="load">{{ t('agentSettings.reload') }}</Button>
        </div>
      </form>

      <section class="feature-card">
        <h2>{{ t('agentSettings.webSearchSyntax') }}</h2>
        <p class="feature-hint">{{ t('agentSettings.webSearchSyntaxHint') }}</p>
        <div class="mt-3 flex flex-wrap gap-2">
          <code
            v-for="operator in WEB_SEARCH_SYNTAX_OPERATORS"
            :key="operator"
            class="rounded-[var(--radius-xs)] border border-[var(--border-subtle)] bg-[var(--bg-hover)] px-2 py-1 font-mono text-[11.5px] text-[var(--text-secondary)]"
            >{{ operator }}</code
          >
        </div>
      </section>

      <h2 class="text-sm font-semibold">{{ t('agentSettings.webSearchOptions') }}</h2>
      <article
        v-for="provider in providers"
        :key="provider.id"
        class="feature-card"
        :data-testid="`web-search-provider-${provider.id}`"
      >
        <header class="flex items-start justify-between gap-4">
          <div class="flex min-w-0 items-start gap-3">
            <Globe class="mt-0.5 size-5 shrink-0 text-[var(--text-tertiary)]" :stroke-width="1.5" />
            <div class="min-w-0">
              <h2 class="!mb-1">
                {{ t(`agentSettings.webSearchProviders.${provider.id}.name`) }}
                <Badge :tone="tone[provider.reachability]">{{
                  t(`agentSettings.webSearchReachability.${provider.reachability}`)
                }}</Badge>
              </h2>
              <p class="feature-hint">
                {{ t(`agentSettings.webSearchProviders.${provider.id}.description`) }}
              </p>
              <p class="feature-hint">
                {{ t(`agentSettings.webSearchProviders.${provider.id}.note`) }}
              </p>
            </div>
          </div>
          <div class="feature-actions shrink-0">
            <Button
              size="sm"
              :aria-label="`${t('agentSettings.webSearchDocs')} ${provider.id}`"
              @click="openDocs(provider.docs)"
              ><ExternalLink class="size-3.5" />{{ t('agentSettings.webSearchDocs') }}</Button
            >
            <Switch
              :model-value="form.providers[provider.id].enabled"
              :label="`${t('agentSettings.enabled')} ${provider.id}`"
              :disabled="busy"
              @update:model-value="toggle(provider.id, $event)"
            />
          </div>
        </header>
        <div class="feature-grid mt-3">
          <label v-if="provider.kind !== 'fetch'" class="feature-field"
            >{{ t('agentSettings.webSearchEndpoint')
            }}<input
              v-model="form.providers[provider.id].endpoint"
              class="feature-input font-mono"
              type="url"
              :disabled="busy"
              :placeholder="provider.endpoint"
          /></label>
          <div v-else class="feature-field">
            <span>{{ t('agentSettings.webSearchFetchEndpoint') }}</span>
            <code class="font-mono text-[12px] break-all text-[var(--text-secondary)]">{{
              provider.fetchEndpoint
            }}</code>
          </div>
          <label v-if="provider.requiresKey" class="feature-field"
            >{{ t('agentSettings.apiKey')
            }}<input
              v-model="keys[provider.id]"
              class="feature-input"
              type="password"
              autocomplete="off"
              spellcheck="false"
              :disabled="busy"
              :placeholder="keyPlaceholder(provider.id, provider.keyEnv)"
            /><span
              v-if="form.providers[provider.id].keySource === 'provider'"
              class="feature-hint"
              >{{ t('agentSettings.webSearchKeyFromProvider') }}</span
            ></label
          >
          <div v-else class="feature-field">
            <span>{{ t('agentSettings.apiKey') }}</span>
            <p class="feature-hint">{{ t('agentSettings.webSearchNoKey') }}</p>
          </div>
        </div>
        <div class="mt-3 flex flex-wrap items-center gap-3">
          <Button
            v-if="provider.requiresKey && form.providers[provider.id].keySource === 'stored'"
            size="sm"
            :disabled="busy"
            :aria-pressed="Boolean(cleared[provider.id])"
            @click="cleared[provider.id] = !cleared[provider.id]"
            >{{
              cleared[provider.id]
                ? t('agentSettings.webSearchKeyWillClear')
                : t('agentSettings.webSearchClearKey')
            }}</Button
          >
          <Button
            size="sm"
            variant="primary"
            :disabled="busy"
            :aria-label="t('agentSettings.webSearchSaveProvider', { provider: providerName(provider.id) })"
            @click="saveProvider(provider.id)"
            >{{ t('agentSettings.save') }}</Button
          >
        </div>
      </article>
      <p class="feature-hint">{{ t('agentSettings.webSearchPrivacy') }}</p>
      <p class="feature-hint">{{ t('agentSettings.newSessionHint') }}</p>
    </template>
  </div>
</template>
