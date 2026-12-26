/**
 * Recommended channel providers, taken from infinite-canvas's channel sponsor
 * list (`packages/workbench/src/constant/channel-sponsors.ts`).
 *
 * They are ordinary selectable provider presets: picking one prefills the name,
 * base URL and protocol, and the user still enters their own API key. Custom
 * providers stay available as before; these are simply preferred (listed first
 * in the add-provider catalog).
 */

import type { ProviderPreset } from './provider-presets'

export interface RecommendedChannelProvider {
  id: string
  name: string
  description: string
  /** Channel service root as infinite-canvas stores it (without /v1). */
  baseUrl: string
  website: string
}

export const INFINITE_CANVAS_CHANNEL_PROVIDERS: readonly RecommendedChannelProvider[] = [
  {
    id: 'kunrouai',
    name: '坤肉AI',
    description: 'AI 视觉创作与 API 开放平台',
    baseUrl: 'https://api.kunrouai.com',
    website: 'https://kunrouai.com/'
  },
  {
    id: 'modelgo',
    name: 'ModelGo',
    description: '生图生视频API 最新海内外模型 最低至 3 折',
    baseUrl: 'https://api.modelgo.ai',
    website: 'https://modelgo.ai/'
  },
  {
    id: 'apimart',
    name: 'APIMart',
    description: '低价图片、视频生成 API',
    baseUrl: 'https://api.apimart.ai',
    website: 'https://apimart.ai/'
  },
  {
    id: 'atlascloud',
    name: 'Atlas Cloud',
    description: '全模态 AI 推理平台',
    baseUrl: 'https://api.atlascloud.ai',
    website: 'https://www.atlascloud.ai/'
  },
  {
    id: 'metaso',
    name: '秘塔科技',
    description: 'MiniMax H3 视频生成 API',
    baseUrl: 'https://metaso.cn/api',
    website: 'https://metaso.cn/'
  },
  {
    id: '88api',
    name: '88API',
    description: '无限画布深度优化分支',
    baseUrl: 'https://88api.net',
    website: 'https://88api.net/'
  },
  {
    id: 'infistar',
    name: '无限星河AI',
    description: '全能多模态 API',
    baseUrl: 'https://www.infistar.cc',
    website: 'https://www.infistar.cc/'
  },
  {
    id: 'compshare',
    name: '优云智算',
    description: 'H3 视频生成 API',
    baseUrl: 'https://api.modelverse.cn',
    website: 'https://www.compshare.cn/'
  },
  {
    id: 'khala',
    name: '卡拉 Khala',
    description: 'GPT-Image 0.015 元/张的多模型 API',
    baseUrl: 'https://api.khala.online',
    website: 'https://khala.online/'
  },
  {
    id: 'packycode',
    name: 'PackyCode',
    description: '稳定高效的 API 中转服务',
    baseUrl: 'https://www.packyapi.com',
    website: 'https://www.packyapi.com/'
  },
  {
    id: 'klong',
    name: 'Klong',
    description: 'AI API 中转服务',
    baseUrl: 'https://api.klong.lat',
    website: 'https://api.klong.lat/'
  },
  {
    id: 'heyroute',
    name: 'HeyRoute',
    description: '全能多模态 API 服务商',
    baseUrl: 'https://heyroute.ai',
    website: 'https://heyroute.ai/'
  }
]

/** Provider presets: name, base URL (version root) and protocol prefilled; key left to the user. */
export const RECOMMENDED_PROVIDER_PRESETS: readonly ProviderPreset[] =
  INFINITE_CANVAS_CHANNEL_PROVIDERS.map((channel) => ({
    id: channel.id,
    name: channel.name,
    protocol: 'openai-completions' as const,
    defaultBaseUrl: `${channel.baseUrl.replace(/\/+$/, '')}/v1`,
    placeholderApiKey: 'sk-...',
    keyUrl: channel.website,
    catalogGroup: 'infinite-canvas' as const,
    authHeader: true,
    defaultModelId: '',
    documentation: channel.description,
    sources: ['infinite-canvas'],
    models: []
  }))

/** Recommended presets (shown under the `infinite-canvas` catalog category, first). */
export const RECOMMENDED_PROVIDER_IDS: readonly string[] = INFINITE_CANVAS_CHANNEL_PROVIDERS.map(
  (channel) => channel.id
)
