import type { MediaScriptCapability } from './types'

const optionDocs: Record<MediaScriptCapability, string[]> = {
  image: [
    '@param {string|undefined} params.options.size 图片像素尺寸，如 1024x1024；自动时未设置',
    '@param {string|undefined} params.options.ratio 原始图片比例，如 16:9 或 1024:768；是否支持由脚本决定',
    '@param {string|undefined} params.options.resolution 图片分辨率档位，如 1K、2K、4K',
    '@param {string|undefined} params.options.quality 质量：auto / low / medium / high / xhigh / max',
    '@param {number|undefined} params.options.count 生成数量（1–15），未设置视为 1',
    '@param {string|undefined} params.options.background transparent 表示透明背景',
    '@param {string|undefined} params.options.mask 改图蒙版 data URL；只有声明的模型才会收到'
  ],
  video: [
    '@param {string|undefined} params.options.mode frames 首尾帧；reference 多素材参考',
    '@param {number|undefined} params.options.seconds 视频时长，单位秒',
    '@param {string|undefined} params.options.size 视频像素尺寸（1280x720）或比例（16:9），原样透传',
    '@param {string|undefined} params.options.resolution 分辨率，如 720p、1080p、768P',
    '@param {string|undefined} params.options.ratio 宽高比，如 16:9',
    '@param {boolean|undefined} params.options.generateAudio 是否生成音频',
    '@param {boolean|undefined} params.options.watermark 是否添加水印',
    '@param {number|undefined} params.options.seed 随机种子；上游不支持时不发送'
  ]
}

const resultDocs: Record<MediaScriptCapability, string> = {
  image:
    '@returns {Promise<Array<string|{url:string}|{b64_json:string,revised_prompt?:string}>>} 图片 URL / data URL 数组，或包含 url / b64_json 的对象数组',
  video:
    '@returns {Promise<object>} 创建返回 {id, status?}；查询返回 {status, progress?, result?:{url,requiresAuth?,headers?}, fallback?:{url}, error?, notFound?}；status 为 queued/running/completed/failed/cancelled/unknown 或 pending'
}

const destructuring: Record<MediaScriptCapability, string> = {
  image: `const { model, prompt, images, options, baseUrl, apiKey, utils } = params;
const { size, ratio, resolution, quality, count, background, mask } = options;`,
  video: `const { model, prompt, images, options, taskId, baseUrl, apiKey, utils, config } = params;
const { mode, seconds, size, resolution, ratio, generateAudio, watermark, seed } = options;`
}

/**
 * Wraps one script body into the shared source format (a JSDoc contract plus
 * `async function main(params)`), the same shape infinite-canvas uses so a
 * script written for either app is easy to move across.
 */
export function createMediaScriptSource(
  capability: MediaScriptCapability,
  body = `${destructuring[capability]}\n\n// 在这里调用服务并 return 结果；辅助方法通过 utils.xxx 使用。\nthrow new Error("SCRIPT_NOT_IMPLEMENTED");`,
  /**
   * Optional parameter validation run before anything paid happens. Receives
   * the same params shape as `main` (no network) and returns error strings.
   */
  validateBody?: string
): string {
  const lines = [
    '由应用调用 main(params)，无需手动调用；按需从 params 解构，新增参数不影响现有写法。',
    'params 是本次调用的全部输入，请求配置与请求体逐字段换行书写。',
    '@param {object} params 本次调用的全部参数',
    `@param {'${capability}'} params.capability 当前用途`,
    '@param {string} params.model 模型名称，不含渠道前缀',
    '@param {string} params.baseUrl 渠道服务地址，无尾部斜杠（图片渠道已归一到 Images API 根）',
    '@param {string|null} params.apiKey 渠道密钥，勿写死在源码中',
    '@param {string} params.prompt 本次提示词',
    '@param {string[]} params.images 参考素材链接（http / data URL），按输入顺序排列；已上传图床时优先为公网链接',
    '@param {Array<{dataUrl:string,mimeType:string,fileName:string}>} params.sourceImages 参考图的本地 data URL 形态，需要上传字节时使用',
    '@param {string[]} params.videos 参考视频链接；当前请求形态为空数组',
    '@param {string[]} params.audios 参考音频链接；当前请求形态为空数组',
    '@param {string|undefined} params.taskId 视频创建时未设置；查询时为创建返回的 id',
    '@param {object} params.options 当前用途的生成设置；视频查询时为空对象',
    '@param {object|undefined} params.config 模型媒体配置（customJson / openaiReference）',
    '@param {AbortSignal|undefined} params.signal 取消信号；utils 中的请求自动携带',
    ...optionDocs[capability],
    '@param {object} params.utils 辅助方法；请求自动使用渠道请求头、Bearer 鉴权、代理与取消信号',
    '@param {function(string):string} params.utils.url url(path)，相对路径拼接 baseUrl（不追加 /v1）',
    '@param {function(string, object=, object=):Promise<unknown>} params.utils.http.post post(path, body, {headers, params, responseType, timeout, auth})，body 可为对象或 FormData',
    '@param {function(string, object=):Promise<unknown>} params.utils.http.get get(path, {headers, params, responseType, timeout, auth})',
    '@param {object} params.utils.http 见 post / get / url',
    '@param {function(object):Promise<unknown>} params.utils.request request({method,url,headers,data,params,responseType,timeout,auth})，原始请求；url 可为相对路径',
    '@param {function(string):string} params.utils.url 同 utils.url',
    '@param {function(function, function, object=):Promise<unknown>} params.utils.poll poll(request, extract, {intervalMs,timeoutMs})，extract 返回 null/undefined/false 时继续；默认间隔 2500ms、超时 300000ms',
    '@param {function(number):Promise<void>} params.utils.sleep sleep(ms)，可取消的等待',
    '@param {function(string|Blob):Promise<Blob>} params.utils.toBlob 将链接 / data URL / Blob 转成 Blob',
    '@param {function(string|Blob):Promise<string>} params.utils.toDataUrl 将链接 / Blob 转成 data URL',
    '@param {function(string|Blob):Promise<string>} params.utils.toPublicUrl 已有公网链接原样返回；data URL 在配置图床时上传后返回公网链接，否则原样返回',
    resultDocs[capability]
  ]
  return [
    '/**',
    ...lines.map((line) => ` * ${line}`),
    ' */',
    'async function main(params) {',
    ...body.split('\n').map((line) => (line ? `    ${line}` : '')),
    '}',
    ...(validateBody
      ? [
          '/**',
          ' * 提交前的参数校验：返回错误说明数组；没有问题时返回空数组。',
          ' * @param {object} params 与 main 相同形状的输入（不含请求）',
          ' * @returns {string[]}',
          ' */',
          'function validate(params) {',
          ...validateBody.split('\n').map((line) => (line ? `    ${line}` : '')),
          '}'
        ]
      : [])
  ].join('\n')
}
