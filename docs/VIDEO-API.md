# 视频生成协议与请求体

> 本文档描述 Pi-Harness 视频生成的**实际**实现：调用脚本适配层、12 种内置协议、请求体形状、状态归一化、付费去重与任务恢复。
> 源码依据：`src/shared/video/types.ts`、`src/shared/media-scripts/*`（内置脚本源码）、`src/main/services/media/media-script-runtime.ts`（脚本运行时）、`src/main/services/video/video-script-adapter.ts`、`video-parameters.ts`、`video-service.ts`、`video-task-store.ts`。

---

## 0. 对接层：媒体调用脚本（参考 infinite-canvas）

请求的形状不再写死在主进程的 switch 里，而是放在**可编辑的 JS 调用脚本**里：

```text
provider   → 端点 + 凭据 + 固定请求头
model      → model id + 媒体能力（t2v / i2v）+ scriptId / script
script     → 一段 JS 源码：async function main(params)（可选 validate(params)）
```

- 内置脚本位于 `src/shared/media-scripts/`：图片 4 个（`openai-image`、`openai-responses-image`、`gemini-image`、`grok-image`），视频 12 个（id 与旧协议同名：`openai-videos`、`dashscope`、`volcengine`、`google`、`minimax`、`vidu`、`runway`、`luma`、`zhipu`、`siliconflow`、`stability`、`custom-json`）。
- 主进程运行时 `media-script-runtime.ts` 用 `new Function` 执行 `main(params)`，脚本只能通过 `utils` 访问网络：`utils.http.get/post/url`、`utils.request`、`utils.poll`、`utils.sleep`、`utils.toBlob`、`utils.toDataUrl`、`utils.toPublicUrl`。请求自动带上渠道固定请求头与 `Authorization: Bearer`（脚本可用 `auth: false` 关闭，或自己设置 `Authorization` / `x-goog-api-key` 等）；FormData 请求体的 `Content-Type` 由运行时负责，脚本设置也会被移除。
- `params` 形状（与 infinite-canvas 一致）：`model`、`baseUrl`、`apiKey`、`prompt`、`images`（参考素材链接，图床开启时优先为公网 URL）、`sourceImages`（本地 data URL 形态，需要上传字节时用）、`videos`、`audios`、`options`、`taskId`（视频：未设置=创建，有值=查询）、`config`（模型媒体配置，如 `customJson` / `openaiReference`）、`utils`。
- 图片脚本返回「图片 URL / data URL / `{b64_json, revised_prompt}`」数组；视频脚本创建返回 `{id, status?}`，查询返回 `{status, progress?, result?:{url, requiresAuth?, headers?}, fallback?, error?, notFound?}`（`status` 可用 `queued/running/completed/failed/cancelled/unknown` 或 `pending`）。
- 校验：脚本可定义 `validate(params)` 返回错误说明数组，在任何付费请求前执行（如 `stability` 必须带参考图、`openai-videos` 不能同时发 resolution 与 aspectRatio、`custom-json` 必须有映射）。
- 模型配置：`video.scriptId` 选内置脚本或自定义脚本 id，`video.script`（旧字段，仍兼容）直接用自定义源码覆盖内置脚本；两者都缺时回退到旧的 `video.protocol`，再按 `provider.baseUrl` 推断。旧的 12 个协议 id 就是内置脚本 id，所以老配置无需修改；任务记录会保存提交时的脚本源码，之后查询不依赖模型配置再改。
- **脚本库**（与 infinite-canvas 一致）：脚本由所有模型共享，存在 Pi-Harness 元数据的 `mediaScripts`（`scripts` 自定义脚本 + `removedBuiltinIds` 被隐藏的内置脚本）里；模型只保存 `scriptId`。IPC：`media:scripts:list/save/remove/restore`（Main 端校验形状并试用编译源码）。新建/编辑自定义脚本；内置脚本可隐藏与恢复；模型菜单的调用脚本下拉显示脚本名称与说明。旧的每模型 `video.script` / `image.script` 仍被读取，但 UI 不再写入（保存时清空）。
- **视频参考模式**：请求新增 `videoMode: 'frames' | 'reference'`（缺省仍按模型名启发式），透传为脚本的 `options.mode`：`frames` 首尾帧，`reference` 场景参考（`dashscope` / `volcengine` 脚本已适配），并计入指纹。
- **模型用途与配置**：完全按 infinite-canvas：模型的媒体配置只有「用途（图片/视频互斥，视频开关即允许 t2v+i2v）」+「调用脚本 id」；模型菜单不再写 `t2v/i2v` 拆分、`protocol`、`timeoutMs`、`maxPromptLength`、`generationDefaults/overrides`、`constraints`、`openaiReference`、`customJson` 等旧字段（Main 保留只读兼容解析，旧配置仍可查询/运行）。
- **推荐供应商**：内置 infinite-canvas 的 12 个渠道供应商预设（坤肉AI / ModelGo / APIMart / Atlas Cloud / 秘塔科技 / 88API / 无限星河AI / 优云智算 / 卡拉 Khala / PackyCode / Klong / HeyRoute），在「添加供应商」目录里单列为 `infinite-canvas` 分类并置顶显示；只预填名称/地址/协议，API Key 仍由用户填写；自定义供应商保留。
- **默认模型**：设置里可指定默认图片/视频模型（`settings.media.defaultImageModel/defaultVideoModel`），媒体工作室打开时预选。
- 付费纪律不变：脚本只决定请求形状；指纹去重、创建不重试、`submission_unknown` / `download_pending` 恢复、只读探针仍由 `video-service.ts` 负责。指纹包含 `scriptId` 与脚本源码哈希，换脚本即视为新的付费调用。探针把「脚本查询返回 `notFound: true`」或 401/403/404 判为 rejected，其余为 unreadable；探针只发只读状态查询，不发创建请求。
- 图片对接层同样换成脚本：`ProviderService.invokeImageModel` 请求选项对齐为 `size`、`quality`（auto/low/medium/high/xhigh/max）、`ratio`、`resolution`、`count`（1–15）、`background`、多张参考图 `images[]`（旧 `sourceImage` 仍兼容）与 `maskImage`；默认脚本按模型 id 与端点推断（`gpt-image` / 通用 → `openai-image`，主线模型 → `openai-responses-image`，googleapis 上的 gemini → `gemini-image`，x.ai 上的 grok → `grok-image`）。Step fun 的聊天模型 SVG 兜底路径保留在主进程。模型可用 models.json 的 `image.scriptId` / `image.script` 覆盖。

---

## 1. 分层（内置脚本的形状）

```text
provider   → 端点 + 凭据 + 固定请求头
model      → model id + 媒体能力（t2v / i2v）
protocol   → 这条 model 的内置脚本 id（旧字段，等价于 scriptId；脚本决定请求体）
```

协议是**独立的显式选择**，因为同一个 provider 可能同时托管聊天模型和说不同异步任务 API 的视频模型。

**视频配置写在模型自己的 `models.json` 条目里**，键名 `video`：

```json
{
  "providers": {
    "geeknow": {
      "baseUrl": "https://api.geeknow.ai/v1",
      "api": "openai-completions",
      "models": [
        {
          "id": "manxue-2.5",
          "name": "manxue-2.5",
          "video": {
            "t2v": false,
            "i2v": true,
            "protocol": "openai-videos",
            "openaiReference": "json",
            "timeoutMs": 600000,
            "maxPromptLength": 2500,
            "generationDefaults": { "duration": 30, "aspectRatio": "16:9" },
            "constraints": {
              "duration": { "values": [30] },
              "aspectRatio": { "values": ["1:1", "3:4", "4:3", "9:16", "16:9", "21:9"] }
            }
          }
        }
      ]
    }
  }
}
```

要点：

- Pi 的 models.json 校验不会拒绝未知字段（TypeBox Object 未设 `additionalProperties: false`），所以这个块不会让 Pi 起不来；Pi-Harness 读写时也会保留不认识的键。实测：`name` 写成数字会让 Pi 报 `Invalid models.json schema`，而 `video` 块（含写错的子键）不会——写错的项只是不生效。
- 模型列表仍按 provider 的模型拉取接口获取，**没有第二条发现通道**。中转站不返回的模型，直接在 `models.json` 里手写一条（带 `video`）就能出现在「模型 › 视频模型」和「媒体 › 视频生成」里。
- 旧版本把同一份配置存在 Pi-Harness 元数据（`metadata.models[...].media` + `capabilities.video`）。读取时 `models.json` 优先，没有 `video` 块才回退到那份镜像；写入时两处一起更新，降级回旧版本仍然可用。
- Pi 的 agent loop 仍不会把聊天请求发到视频端点：它只读 `api` / `baseUrl` / `models[].id`，`video` 对它没有意义。

**协议就是请求形状**：没有第二层「请求格式」需要配置，协议自身决定发什么字段。唯一的例外是 `custom-json`，它需要用户自己声明映射。

解析顺序：模型显式设置 `video.scriptId` → 旧字段 `video.protocol` → 按 `provider.baseUrl` 推断 → 回退 `openai-videos`；设置了 `video.script` 时用该源码覆盖内置脚本。

---

## 2. 协议一览

| protocol | 创建请求 | 状态查询 | 认证 | 图生视频 |
|---|---|---|---|---|
| `openai-videos` | `POST /videos` | `GET /videos/{taskId}` | `Authorization: Bearer` | ✅ 源图默认 multipart 文件字段；`video.openaiReference = json` 时改为 JSON 字符串 |
| `dashscope` | `POST /services/aigc/video-generation/video-synthesis` | `GET /tasks/{taskId}` | Bearer + `X-DashScope-Async: enable` | ✅ `input.media[]`；参考模型 `type: reference_image`，图生视频模型 `first_frame` |
| `volcengine` | `POST /contents/generations/tasks` | `GET /contents/generations/tasks/{taskId}` | Bearer | ✅ `content[]` 图片项；Seedance 2.x 带 `role: reference_image` |
| `google` | `POST /models/{model}:predictLongRunning` | `GET /operations/{taskId}` | `x-goog-api-key` | ✅ `instances[].image` |
| `minimax` | `POST /video_generation` | `GET /query/video_generation/{taskId}` | Bearer | ✅ `content[]` + `role: reference_image` |
| `vidu` | `POST /ent/v2/text2video`（图生走 `/ent/v2/img2video`） | `GET /ent/v2/tasks/{taskId}/creations` | `Authorization: Token` | ✅ `images[]` |
| `runway` | `POST /text_to_video`（图生走 `/image_to_video`） | `GET /tasks/{taskId}` | Bearer + `X-Runway-Version` | ✅ `promptImage` |
| `luma` | `POST /generations` | `GET /generations/{taskId}` | Bearer | ✅ `keyframes.frame0` |
| `zhipu` | `POST /video/generations` | `GET /async-result/{taskId}` | Bearer | ✅ `image_url` |
| `siliconflow` | `POST /video/submit` | **`POST /video/status`**（body 带 `requestId`） | Bearer | ✅ `images[]` + `role: first_frame` |
| `stability` | `POST /image-to-video`（multipart 上传首帧） | `GET /image-to-video/result/{taskId}`（`Accept: video/*`） | Bearer | ✅ 只支持图生视频 |
| `custom-json` | 用户声明 `createPath` | 用户声明 `queryPath`（必须含 `{taskId}`，固定 GET） | bearer / header / query | 需显式声明 `sourceImage` 字段 |

所有路径都拼在 provider 的 `baseUrl` 之后，`baseUrl` 尾部斜杠会被裁掉。

---

## 3. 各协议的请求体形状

只有 DashScope 会附加 `X-DashScope-Async: enable`；其余协议按需补 `Content-Type: application/json` 与 `Accept: application/json`。

### 3.1 `openai-videos`（Sora 2 等）

文生视频是 JSON：

```json
{ "model": "sora-2", "prompt": "…", "seconds": "8", "size": "1280x720", "seed": 42 }
```

图生视频**改为 `multipart/form-data`**。`/v1/videos` 的 `input_reference` 是上传的文件分片（而非 JSON 里的字符串），因此整个 body 变成 multipart，并且必须**删除** `Content-Type`，让运行时自己写入带 boundary 的值：

```text
model=sora-2
prompt=…
seconds=8
input_reference=<二进制文件，文件名 reference.png，类型 image/png>
```

`seconds` / `size` / `seed` 在 multipart 里都是字符串字段。`size` 由 `size` 参数直出，或从 `resolution` + `aspectRatio` 查表得到（720p / 1080p × 16:9 / 9:16 / 1:1）。

用中转站转发 Kling / Vidu / Seedance / MiniMax 时，`/v1/videos` 只是中转站的约定路径，`input_reference` 的文件分片常被拒绝（`400 unsupported field input_reference`）或静默忽略。模型的 `video.openaiReference` 就是为这一情形准备的显式开关：

| 取值 | 请求体 | 适用 |
|---|---|---|
| `multipart`（默认） | `multipart/form-data`，`input_reference` 为文件分片 | Sora 官方接口 |
| `json` | `application/json`，`input_reference` 为 `data:image/png;base64,…` 字符串 | 只吃 JSON 的中转站 |

`/v1/videos` 本身是 Sora 的形状：为非 Sora 模型选择该协议时，模型表单会提示这一点——中转提供厂商协议（`vidu` / `minimax` / `custom-json` 等）时应改选厂商协议，参考图才会落到厂商认识的字段里。**例外是 New API 这类网关**：它的 `/v1/videos` 由各家插件分别解码，Kling / Vidu / 即梦等都能吃同一套字段，见 §9。

### 3.2 `dashscope`（万相 / 可灵 / Vidu）

统一异步规范，Header 带 `X-DashScope-Async: enable`：

```json
{
  "model": "wan3.0-i2v",
  "input": { "prompt": "…", "media": [{ "type": "first_frame", "url": "data:image/png;base64,…" }] },
  "parameters": { "size": "1280x720", "duration": 5, "seed": 42 }
}
```

图生视频的图片位置**按模型区分**：

| model id 特征 | 图片字段 |
|---|---|
| `wanx` / `wan2` 系列（旧） | `input.img_url` |
| 参考模型（model id 含 `r2v` / `reference2video` / `omni`，或 `wan3.0-video`、`happywan`、`happyhorse`） | `input.media[]`，`type` 为 `reference_image`（参考图只作为画面元素，不作为任何一帧） |
| 其余（万相 3.0 i2v、可灵、Vidu 图生视频） | `input.media[]`，`type` 为 `first_frame` |

`parameters` 里只出现调用方（或模型配置）真正设置过的字段：`size`、`resolution`、`ratio`（来自 `aspectRatio`）、`duration`、`audio`、`seed`。协议不做「格式门禁」，模型接不接受这些参数由上游决定；需要抑制某个参数时用 `overrides.<param>.omit`。

### 3.3 `volcengine`（Seedance）

参数被折进 prompt 的 CLI 风格 flag 中，`content` 是数组：

```json
{
  "model": "doubao-seedance-…",
  "content": [
    { "type": "text", "text": "…\n--ratio 16:9 --resolution 1080p --dur 8 --audio true" },
    { "type": "image_url", "image_url": { "url": "data:image/png;base64,…" }, "role": "reference_image" }
  ]
}
```

Seedance 2.x 的参考图带 `role: reference_image`（参考图作为画面元素，不作为首帧）；1.x 没有该 role，仍按首帧发送。支持的 flag：`--ratio`（来自 `aspectRatio`）、`--rs <像素尺寸>`（来自 `1280x720` 形式的 `size`）、`--resolution`、`--dur`、`--seed`、`--audio`。像素尺寸**不会**被折进 `--ratio`——那正是上游会拒绝的写法。

### 3.4 `google`（Veo）

```json
{
  "instances": [{ "prompt": "…", "image": { "mimeType": "image/png", "bytesBase64Encoded": "…" } }],
  "parameters": { "durationSeconds": 8, "aspectRatio": "16:9", "resolution": "1080p" }
}
```

返回 operation，`done: true` 即完成；结果 URL 取自 `response.generateVideoResponse.generatedSamples.0.video.uri` 或 `response.generatedVideos.0.video.uri`。

### 3.5 `minimax`（H3 系列）

`content[]` 多模态数组，恰好一个文本项；参考图以 `role: reference_image`（多模态参考生视频）加入，图片作为画面里的元素出现，不会成为任何一帧：

```json
{
  "model": "…",
  "content": [
    { "type": "text", "text": "…" },
    { "type": "image_url", "image_url": { "url": "data:image/png;base64,…" }, "role": "reference_image" }
  ],
  "resolution": "768P",
  "duration": 6,
  "ratio": "adaptive"
}
```

`resolution` / `duration` / `ratio` 是必填项，模型未声明时路由器填入 `768P` / `6` / `16:9`（最小可用档位）。参考模式的 `ratio` 可以显式指定，未指定时为 `adaptive`。有 `generate_audio` 布尔开关。

### 3.6 `vidu`

```json
{ "model": "viduq1", "prompt": "…" }
```

图生视频换成 `POST /ent/v2/img2video`，源图进 `images[]`；`duration` 与 `seed` 按 Vidu 要求以**字符串**发送，文本模式额外带 `aspect_ratio` 与 `resolution`。认证头是 `Authorization: Token <key>`（不是 Bearer）。

状态查询 `GET /ent/v2/tasks/{taskId}/creations`：`state` 为 `created` / `queueing` / `processing` / `success` / `failed`，结果取 `creations[0].url`。

### 3.7 `runway`

```json
{ "model": "gen4_turbo", "promptText": "…", "ratio": "1280:720", "duration": 10 }
```

图生视频走 `/image_to_video`，源图进 `promptImage`（data URI）。所有请求都带固定版本头 `X-Runway-Version: 2024-11-06`（provider 自己配了同名头则以 provider 为准）。

Runway 的 `ratio` 是**像素比例**，所以路由会把宽高比翻译成像素比：`16:9→1280:720`、`9:16→720:1280`、`1:1→960:960`、`4:3→1104:832`、`3:4→832:1104`、`21:9→1584:672`；`size` 本身是 `1280x720` 形式时直接用 `1280:720`，否则默认 `1280:720`。

状态查询 `GET /tasks/{taskId}`：`status` 为 `PENDING` / `RUNNING` / `SUCCEEDED` / `FAILED`，结果取 `output[0]`。

### 3.8 `luma`

```json
{ "model": "ray-2", "prompt": "…", "resolution": "720p", "duration": "5s", "aspect_ratio": "16:9" }
```

`duration` 是带 `s` 后缀的字符串。图生视频用 `keyframes.frame0 = { "type": "image", "url": "data:…" }`。

状态查询 `GET /generations/{taskId}`：`state` 为 `pending` / `dreaming`（按 running 处理）/ `completed` / `failed` / `deleted`（按 cancelled 处理），结果取 `assets.video`，错误取 `failure_reason`。

### 3.9 `zhipu`（CogVideoX）

```json
{ "model": "cogvideox", "prompt": "…", "image_url": "data:…", "with_audio": false, "size": "1280x720" }
```

`size` 只在能推出像素尺寸时发送（`size` 本身是像素尺寸，或 `resolution` 已是像素写法）。

状态查询 `GET /async-result/{taskId}`：`task_status` 为 `PROCESSING` / `SUCCESS` / `FAIL`，结果取 `video_result[0].url`。

### 3.10 `siliconflow`

```json
{
  "model": "MiniMaxAI/MiniMax-H3",
  "prompt": "…",
  "resolution": "768p",
  "ratio": "16:9",
  "duration": 5,
  "images": [{ "url": "data:image/png;base64,…", "role": "first_frame" }]
}
```

图生视频靠 `images[]` 触发（每个元素必须同时有 `url` 和 `role`），与文生视频共用一个 `/video/submit`。`resolution` 与 `ratio` 直出（上游档位由模型约束声明，如 H3 是 `480p` / `768p`），`duration` 按秒计费。参考图已决定画面比例，所以带 `images` 时不再发 `ratio`。旧的 `image` / `image_size` 字段上游已不生效，本版不再发送。

状态查询是 **POST**：`POST /video/status`，body `{ "requestId": "…" }`；`status` 为 `Pending` / `Processing` / `Succeed` / `Failed`，结果取 `results.videos[0].url`，原因取 `reason`。

### 3.11 `stability`

只支持图生视频。创建请求是 multipart：`image` 是首帧文件分片，可选 `seed`；`Content-Type` 必须留空由运行时写入 boundary。

状态查询 `GET /image-to-video/result/{taskId}` 且 `Accept: video/*`：

| HTTP | 含义 |
|---|---|
| `202` | 仍在渲染，body 是 `{ "status": "IN_PROGRESS" }` |
| `200` | 渲染完成，**body 就是视频字节** |

因为 200 返回的是产物而不是状态文档，这条查询标记为 `binaryResult`，路由器只读 HTTP 状态、不解析 body；结果为 `completed` 时把该 URL 当作需要凭据的结果地址，下载时再带 `Authorization` 与 `Accept: video/*` 取回字节。

### 3.12 `custom-json`

声明式映射，**不执行 JS**，只有路径和字面量：

```json
{
  "createPath": "/v1/videos/generations",
  "queryPath": "/v1/videos/{taskId}",
  "contentPath": "/v1/videos/{taskId}/content",
  "auth": "bearer",
  "fixedHeaders": { "X-Foo": "bar" },
  "fixedBody": { "seed_mode": "fixed" },
  "fields": { "prompt": "prompt", "model": "model", "sourceImage": "image.url" },
  "response": { "taskId": "request_id", "status": "status", "resultUrl": "data.0.url" },
  "states": { "completed": ["SUCCESS"], "failed": ["FAILURE"] }
}
```

`fields` 可写的键：`model`、`prompt`、`duration`、`resolution`、`aspectRatio`、`generateAudio`、`seed`、`size`、`sourceImage`。

`contentPath`（可选）是**产物地址**：状态体里没有结果 URL、字节只能从上游自己的接口取时用它（例如 sub2api 的 `/v1/videos/{taskId}/content`）。它必须含 `{taskId}`，命中后按「需要凭据的结果地址」下载；`response.resultUrl` 存在时优先用它。

校验要点：

- `createPath` / `queryPath` / `contentPath` 必须是**同源相对路径**（以 `/` 开头），禁止 `#`、反斜杠、协议前缀、`..`、编码分隔符（`%2e` `%2f` `%5c`）；query 段走白名单正则。
- `fixedHeaders` / `fixedBody` 禁止任何形如 `apiKey` / `authorization` / `token` / `secret` 的键。
- `fixedBody` 不得固化路由器负责的输入（`model`、`prompt`、`duration`、`resolution`、`ratio`、`seed`、`image` 等），否则报"不得冻结参数"。
- `fields` 的路径不可互相前缀；`response.taskId` 必填。
- `response` / `progress` / `error` 路径可含数组下标（`data.results.videos.0.url`）；`fields` 的写路径不可含下标。

---

## 4. 参数与优先级

路由器只认 6 个参数：`size`、`resolution`、`aspectRatio`、`duration`、`generateAudio`、`seed`。

```text
model video.generationDefaults  ←  model video.overrides  ←  调用参数
```

- `overrides.<param>.mode`：`inherit` / `override`（必须带 `value`）/ `omit`。
- 调用参数的优先级最高，但**不能推翻 `omit`**：命中即报 `<param> is disabled for this model`，而不是静默发出一个会被上游拒绝的参数。
- `size` 与 `resolution` / `aspectRatio` 互斥。
- 生成结果里的 `resolved.sources` 记录每个参数来源（`default` / `model` / `call`），`resolved.omitted` 记录被关闭的参数——用于预览和排错。

### 4.1 模型自己声明可用取值（`video.constraints`）

代码里没有厂商规则：一条模型接受哪些值，由它自己的 `constraints` 决定；没有这个块就沿用通用默认（时长 1–60 秒整点、画幅与分辨率不限）。

```json
"constraints": {
  "duration": { "values": [30] },
  "aspectRatio": { "values": ["16:9", "9:16"] },
  "resolution": { "values": ["480p"] },
  "size": { "values": ["1280x720"] }
}
```

- `duration` 支持 `values`（精确集合）或 `min` / `max`（整数秒区间）；两者同时存在时以 `values` 为准。
- `aspectRatio` / `resolution` / `size` 只支持 `values`，比较时大小写不敏感（`480P` 命中 `480p`）。
- 提示词解析（`parseVideoPrompt`）按同一份约束取值：模型只接受 30 秒时，提示词里的「8 秒」不会发出；`竖屏` 之类映射出的画幅不在集合里也会被丢弃，改由模型默认值生效。
- 发送前 `validateVideoParameters` 再校验一次，错误信息直接说这个模型接受什么（例如 `duration must be one of 30 for this model`）。
- 「媒体 › 视频生成」把这些取值显示在输入框下方，避免对着只接受 30 秒的模型写 8 秒。

协议级硬约束（能力开关无法绕过）：

| protocol | 约束 |
|---|---|
| `stability` | 只接受图生视频；文生视频直接报错 |

其余参数约束由三处统一处理：`resolveVideoParameters` 负责值形状与 `size` / `resolution` 互斥，`overrides.<param>.omit` 负责「这个模型永远不发这个参数」，`video.constraints` 负责「这个模型只接受哪些值」。能力解析（`resolveVideoCapabilities`）：`models.json` 的 `video.t2v` / `video.i2v` 优先；未声明时按 model id 模式（`sora` / `veo` / `kling` / `seedance` / `wanx` / `vidu` / `runway` 等）判定；都不命中即"不是视频模型"。

---

## 5. 状态归一化

内部统一 6 态：`queued` / `running` / `completed` / `failed` / `cancelled` / `unknown`。匹配大小写不敏感。

| 协议 | 补充映射 |
|---|---|
| 通用 | queued←`queued,pending,submitted,created,queueing`；running←`running,in_progress,processing,in-progress,generating`；completed←`completed,succeeded,success,succeed,done,finished`；failed←`failed,failure,fail,error,rejected`；cancelled←`cancelled,canceled,cancelled_by_user` |
| `dashscope` | 读 `output.task_status`（`PENDING`/`RUNNING`/`SUCCEEDED`/`FAILED`） |
| `google` | 以 `done` 布尔为准；有 `error.message` 即 `failed` |
| `minimax` | 字段在 `task` 下（`response_format=flat` 时在顶层） |
| `luma` | `dreaming` 视为 running；`deleted` 视为 cancelled |
| `zhipu` | 读 `task_status`：`PROCESSING` / `SUCCESS` / `FAIL` |
| `stability` | 不看 body：`202` 为 running，`200` 为 completed |

`progress` 仅在 0–100 的有限数时保留（容忍 `"45%"`）。结果 URL 必须是 `http(s)` 且**不含用户名/密码**。永不由未知响应推断"已完成"。

---

## 6. 付费纪律与任务恢复

### 6.1 指纹与去重

```text
fingerprint = SHA256(providerKey, baseUrl, scriptId, scriptHash, modelId,
                     mode, 实际参数, prompt, 源图哈希, watermark, resubmit)
```

- `createIfAbsent(fingerprint)` 原子占位；**只有 `created: true` 的那一次才允许发出唯一一次付费 POST**。
- 同指纹再次调用直接查询旧任务，不新建。
- 只有 `resubmit: true` 才绕过指纹（用户明确要求再付一次）。`sessionId` 不参与指纹。
- 参考图按 `reference_image` 发送的路由会在指纹里带上 `referenceImage: true`，不会续用旧版本以首帧发起的任务记录。
- 协议简化为脚本后，旧版本记录的指纹（含旧 `protocol` 字段、无 `scriptHash`）与新记录不会匹配。已提交的任务仍能按记录里的旧 protocol（即内置脚本 id）/ 提交时的脚本源码查询与重试下载（不会重复付费），但用同样的参数重新点一次生成会视为新任务。

每次创建请求还会在任务记录里留下 `submit: { form, fields }`——**只有字段名**（`model`、`prompt`、`input_reference` …），从不含 prompt 或 base64 图片。生成记录会在结果里显示这行字段列表，中转站悄悄丢掉参考图时能直接看出来；提交失败（含 400）时同样会记录。

### 6.2 重试纪律

| 请求 | 策略 |
|---|---|
| 创建 POST | **从不重试**。失败 / 无 taskId / 响应非法 / 超时一律记 `submission_unknown` + `nextAction: check_usage_logs`，绝不自动重提 |
| 状态查询 | 只读，可重试 |
| 下载 | 手动跟随重定向 ≤5 次；重定向跨域不转发凭据 |

创建与状态查询共用一个**模型级超时** `video.timeoutMs`（模型表单与批量能力设置里都能改，默认 300s，范围 5s–600s；图片模型的付费请求也用这个字段）。慢中转站会把「排队」拖过默认窗口，所以超时不再是写死的 120s；比上限更大的手改值会被夹到 600s。真正的取字节（下载）仍走独立的 10 分钟窗口。

### 6.3 任务状态

| 状态 | 含义 | nextAction |
|---|---|---|
| `pending` | 已提交、未到终态 | `query_video_task` |
| `submission_unknown` | 提交结果不明 | `check_usage_logs` |
| `download_pending` | 上游已完成但落盘失败 | `retry_download` |
| `failed` / `cancelled` | 上游明确终态 | `none` |
| `completed` | 已交付 | `none` |

`download_pending` 的恢复**只重新查询 + 重新下载，永不重新生成**（签名 URL 可能已过期，所以先重读上游拿新 URL）。

轮询间隔默认 12s（下限 10s），等待窗口默认 600s。

### 6.4 连接测试

`video.test()` 只发一次**只读**状态查询，task id 固定为账号不可能拥有的 `pi-harness-connection-probe`，因此测试永远不会产生费用。可接受答案只有两种：

- `rejected`：401 / 403 / 404（MiniMax 额外认 400 / 422），或 200 但 body 级 code 表示“无此任务”。New API 网关对不存在的任务回 400 + `task_not_exist`，只有这个 body code 算作 `rejected`，其余 400 / 422 仍判为 `unreadable`。
- `unreadable`：其他一切。

请求未携带凭据（且不是本地免鉴权端点）时，404 不证明密钥有效，直接判 `unreadable`。

---

## 7. 产物落盘

- 项目会话：`{projectRoot}/generate/video`。只允许写入媒体页**已登记**的项目目录，且 App 配置目录不能当项目目录用——构造出来的 IPC 载荷无法把生成变成任意写文件。
- 临时会话：`{userData}/generate/video`（Windows 即 `%APPDATA%\Pi-Harness\generate\video`）。
- `settings.media.videoFolder` 可覆盖：绝对路径原样使用，`~` 展开到 home，相对路径基于 userData。
- 先写 `.tmp` 再 `rename`，避免半截文件。保存失败不算生成失败，状态退回 `download_pending`。
- 渲染进程通过 `pi-media://video/<operationId>` 回放；Main 只按 operation id 查记录，从不接受调用方给的路径。

上限：prompt 8000 字符、源图 200MB（PNG / JPEG / WebP / GIF）、下载 512MB、duration 2–30 秒。

---

## 8. 常见厂商对照

| 模型 / 平台 | 建议协议 | 说明 |
|---|---|---|
| Sora 2 | `openai-videos` | 文生 JSON；图生 multipart 上传 `input_reference` |
| Veo 3.1 | `google` | `instances[].image` 传 base64 + mimeType；轮询 `done` |
| 万相 3.0 / 可灵 | `dashscope` | 一套 `X-DashScope-Async` + `task_id` 轮询即可切换 |
| 万相 2.x（wanx/wan2） | `dashscope` | 按 model id 自动用 `input.img_url` 传首帧 |
| Seedance | `volcengine` | 参数折进 prompt flag |
| Vidu | `vidu` | `Authorization: Token`；结果在 `creations[0]` |
| Runway Gen-4 | `runway` | `promptText` / `promptImage`，像素比例 + 版本头 |
| Luma Ray | `luma` | `duration` 带 `s`；结果在 `assets.video` |
| 智谱 CogVideoX | `zhipu` | `video_result[0].url` |
| SiliconFlow | `siliconflow` | 状态查询是 POST + `requestId`；首帧走 `images[]`（`image_size` / `image` 已废弃） |
| Stability | `stability` | 只有图生视频；结果就是视频字节 |
| Grok Imagine | `custom-json` | xAI 视频形状：`request_id` + `video.url`，配方见 §10.3 |
| MiniMax H3 | `minimax` | `content[]` + 必填 `resolution`/`duration`/`ratio` |
| PixVerse | — | 上游暂无可用接口文档，本版未接入；需要时用 `custom-json` |
| New API 中转站（`/v1/videos`） | `openai-videos` | 结果固定走 `/v1/videos/{id}/content`，需凭据（见 §9） |
| New API 中转站（`/v1/video/generations`） | `custom-json` | `{code,data}` 信封 + 大写状态字面量（见 §9.4） |
| sub2api 中转站 | `custom-json` | xAI 形状：`request_id` + `contentPath` 取字节（见 §10） |

---

## 9. New API 中转站

New API（`QuantumNous/new-api` 及同族网关）把多家厂商的视频模型收进同一个 `baseUrl`，对外同时暴露**OpenAI 视频形状**（`/v1/videos`）和**网关自有统一形状**（`/v1/video/generations`）。通用化方案已经覆盖它，不需要新协议：用 `openai-videos` 即可。

### 9.1 接口面

| 路由 | 形状 | 响应 |
|---|---|---|
| `POST /v1/videos` | OpenAI 视频（JSON 或 multipart） | `{id, object:"video", model, status, progress, created_at}` |
| `GET /v1/videos/{id}` | 同上 | 只有状态，**没有结果 URL** |
| `GET` / `HEAD /v1/videos/{id}/content` | 视频字节 | 需要同一凭据 |
| `POST /v1/video/generations` | 网关自有 | `{id, task_id, status:"queued", model, created_at}` |
| `GET /v1/video/generations/{task_id}` | 网关自有 | `{code:"success", data:{…}}` |
| `POST /kling/v1/videos/text2video`、`/jimeng/?Action=…` | 厂商原生 | 厂商自己的格式与错误码 |

`/v1/videos` 由网关的 host 协议注册，请求要能路由到一个声明了 `openai_video` 的任务插件渠道：内置的 sora / kling / vidu / jimeng / hailuo / doubao / alibaba / google / vertex-ai / xai 都声明了它，没绑定插件的模型在这里选不到渠道。

### 9.2 为什么 `openai-videos` 就是答案

逐字段对得上（对方解码器：New API 仓库的 `plugins/tasks/sora/plugin.js` → `protocols.openai_video.decodeRequest`）：

| 我们发送 | 对方读取 | 说明 |
|---|---|---|
| `model` | 被网关路由到的模型覆盖 | 请求体里的 model 会被替换 |
| `prompt` | `prompt` | 也接受 Responses 形状的 `input` |
| `seconds` | `seconds`，其次 `duration` | 1–3600；JSON 里可以是字符串 |
| `size`（`1280x720`） | `size` 透传 | Kling 渠道会映射到最接近的官方比例 |
| `input_reference` 文件分片 | 显式允许的**唯一**文件字段 | 其它文件字段一律 400 |
| `input_reference` 字符串（data URL） | `image` / `input_reference` | 需要 `openaiReference: "json"` |

查询侧同样对齐：`/v1/videos/{id}` 只返回 `id` / `status`（`queued` / `in_progress` / `completed` / `failed`）/ `progress`，**不带结果 URL**，于是路由器回落到 `/v1/videos/{id}/content`，按「需要凭据的结果地址」下载；创建响应里的 `id` + `status` 也被直接解析。默认的 multipart 是首选，因为 New API 的每个 `openai_video` 插件都收这个文件字段。

`/v1/videos` 的请求体（文件分片除外）会被原样转发给上游的同一个 `/v1/videos`：我们发的 `seconds` / `size` / `seed` 都会到达上游，接不接受由上游决定——官方 Sora 用 `seconds` + `size`，Kling 渠道会把 `size` 映射成最接近的官方比例。

### 9.3 配置

`baseUrl` 要带 `/v1`（与官方 OpenAI 一致），协议显式写 `openai-videos`——自建网关域名推断不出来：

```json
{
  "providers": {
    "my-newapi": {
      "baseUrl": "https://gw.example.com/v1",
      "api": "openai-completions",
      "models": [
        {
          "id": "kling-v2",
          "name": "kling-v2",
          "video": {
            "t2v": true,
            "i2v": true,
            "protocol": "openai-videos",
            "timeoutMs": 600000,
            "constraints": { "duration": { "values": [5, 10] } }
          }
        }
      ]
    }
  }
}
```

### 9.4 网关自有接口（`/v1/video/generations`）

**不要照文档页的响应示例写映射。** 文档给的 `{task_id, status:"completed", url, format, metadata, error}` 在当前实现里没有产出路径；实际是提交 `{id, task_id, status:"queued"}`，查询 `{code:"success", data:{task_id, status, progress, result_url, fail_reason}}`，`status` 为 `NOT_START` / `SUBMITTED` / `QUEUED` / `IN_PROGRESS` / `SUCCESS` / `FAILURE` / `UNKNOWN`。

`custom-json` 配方（同一份路径同时服务提交与查询，靠「读不到就回落」兼容两种信封）：

```json
{
  "protocol": "custom-json",
  "customJson": {
    "createPath": "/v1/video/generations",
    "queryPath": "/v1/video/generations/{taskId}",
    "auth": "bearer",
    "fields": {
      "model": "model",
      "prompt": "prompt",
      "duration": "duration",
      "seed": "seed",
      "sourceImage": "image"
    },
    "response": {
      "taskId": "task_id",
      "status": "data.status",
      "progress": "data.progress",
      "resultUrl": "data.result_url",
      "error": "data.fail_reason"
    },
    "states": { "completed": ["SUCCESS"], "failed": ["FAILURE"] }
  }
}
```

- 提交响应的 `task_id` 在顶层、查询的在 `data` 下。一份 mapping 能同时用：查询不读 `taskId`，提交时 `data.status` 读不到就按「刚提交」处理。
- 大写状态必须写进 `states`：`SUCCESS` / `FAILURE` 不在通用表里（`IN_PROGRESS` / `QUEUED` 通用表已覆盖）。
- `result_url` 是直出地址，下载不带凭据；只有 `/v1/videos/{id}/content` 才需要凭据。
- 后端是 Gemini / Vertex 渠道时，实时查询走另一条 `data` 形状：结果在 `data.url`、状态简化成 `succeeded` / `failed` / `queued`。这类模型把 `resultUrl` 改成 `data.url`（小写状态通用表已覆盖，`states` 仍可保留）。
- 这条接口用 `duration` / `width` / `height`，不是 `size`；要固定画幅就写 `fixedBody`。

### 9.5 已知边界

- 鉴权只认 `Authorization: Bearer <token>`（`TokenAuth` 只裁 `Bearer ` 前缀）。所以**厂商原生路由透传**这条捷径只对用 Bearer 的协议成立；`vidu` 协议发的是 `Authorization: Token`，直连 New API 会 401。
- 即梦的 `/jimeng/?Action=…` 是 POST + query 参数、查询也用 POST；`custom-json` 的状态查询固定 GET，接不了这条路由。
- 连接测试：New API 对不存在的任务回 **400** + `{"code":"task_not_exist"}`（不是 404）。路由器只把这一个 body code 当作「凭据有效」，其余 400 / 422 仍判为不可读。

---

## 10. sub2api 中转站

sub2api（`Wei-Shaw/sub2api`，v0.2.x）把它自己的密钥摆在一层 Grok 渠道前面，视频接口是 **xAI Grok Imagine 的形状**，与 New API 完全不是一套。直连 xAI 也是这个形状，所以下面的配方两边通用。

### 10.1 接口面

| 路由 | 说明 |
|---|---|
| `POST /v1/videos/generations`（也收 `POST /v1/videos`） | 创建，返回 `{request_id}` |
| `GET /v1/videos/{request_id}` | 状态：`{status, video:{url,…}}`；`pending` / `done` / `failed` / `expired` |
| `GET /v1/videos/{request_id}/content` | 视频字节，要同一个密钥 |
| `POST /v1/videos/edits`、`/v1/videos/extensions` | 异步改片 / 续片，本版未接 |

请求体是 xAI 形状：`prompt`、`duration`（秒，整数）、`aspect_ratio`、`resolution`，参考素材放在 `image` / `images` / `reference_images` / `mask` 的 `{ "url": … }` 对象里（旧字段 `image_url` 仍被接受并归一成 `url`）。**没有 `size`、没有 `seconds`、没有 `input_reference`。**

### 10.2 为什么用 `custom-json` 而不是 `openai-videos`

路径虽然重合（`POST /v1/videos` 它也收），但三处不合，选 `openai-videos` 会静默降级：

- 创建响应是 `request_id`，`openai-videos` 读 `id` → 拿不到任务号，直接落 `submission_unknown`。
- 字段名不同：我们发 `seconds` + `size`，它读 `duration` + `aspect_ratio` + `resolution` → 选的时长和画幅被丢掉，上游用默认值，费用照算。
- 状态体是 `{status:"done", video:{url}}`，不是 OpenAI 的 `id`/`status`/`progress`。

### 10.3 配置

```json
{
  "id": "MiniMax-H3",
  "name": "MiniMax-H3",
  "video": {
    "t2v": true,
    "i2v": true,
    "protocol": "custom-json",
    "timeoutMs": 600000,
    "customJson": {
      "createPath": "/v1/videos/generations",
      "queryPath": "/v1/videos/{taskId}",
      "contentPath": "/v1/videos/{taskId}/content",
      "auth": "bearer",
      "fields": {
        "model": "model",
        "prompt": "prompt",
        "duration": "duration",
        "aspectRatio": "aspect_ratio",
        "resolution": "resolution",
        "sourceImage": "image.url"
      },
      "response": { "taskId": "request_id", "status": "status" },
      "states": { "completed": ["done"], "failed": ["failed"], "cancelled": ["expired"] }
    },
    "constraints": {
      "duration": { "min": 4, "max": 15 },
      "resolution": { "values": ["480p", "720p", "1080p"] }
    }
  }
}
```

`baseUrl` 写 `https://<sub2api 域名>/v1`。要点：

- **不映射 `response.resultUrl`。** 状态体里的 `video.url` 是上游 CDN 地址，不保证直连能取；`contentPath` 才按站长的密钥取字节——这也正是 sub2api 教程演示的下载方式。两个都写时 `resultUrl` 优先。
- `duration` / `aspect_ratio` / `resolution` 三个一起就够了，`size` 在这个形状里不存在（`resolveVideoParameters` 已禁止 `size` 与 `resolution` 同时出现）。
- `resolution` 档位与上游清晰度的对应关系（480p→H3 480p、720p→H3 768P、1080p→H3 1080P）由站长在 sub2api 分组里配置；H3 的 2K 需要 `metaso_resolution: "2K"`，它不属于路由器掌握的参数，可以用 `fixedBody` 写死——想要 1080P 与 2K 并存就建两条模型条目，各带自己的 `fixedBody`。

### 10.4 已知边界

- **参考图是 URL，不是文件。** `sourceImage: "image.url"` 把本地首帧写成 `{ "image": { "url": "data:…" } }`；sub2api 会把它原样转给上游，而 xAI / 秘塔按 URL 取图，data URL 未必被接受。图生视频能不能用取决于上游，纯文生视频不受影响（这也是本项目“只用本地文件”与这类“上游自取 URL”接口的结构性冲突，与 §11 第二条同源）。
- 一次生成只送一张参考图；`reference_images[]`、首尾帧、`metaso_reference_videos` / `metaso_reference_audios` 都无法用一份 `fields` 表达（多值数组 + 顺序引用）。
- sub2api 不向上游传递幂等头，也不支持自定义幂等键。重复提交会创建新的计费任务——创建请求“从不重试”的纪律（§6.2）在这里尤其关键。
- sub2api v0.2.22 在**查询或下载**观察到成功时才记视频用量：只提交不轮询可能不结算。我们的轮询是默认行为，不需要额外配置。

---

## 11. 已知边界

- `custom-json` 不支持自定义 HMAC / OAuth、多步骤素材上传、WebSocket，也不支持非 GET 的状态查询和值模板（例如 `"5s"` 这类需要单位后缀的字段、`Token ` 这类需要值前缀的认证）——这些情形需要专用协议。
- 只接受**本地文件 / 对话附件**作为参考图；不能直接使用仅接受公网 URL 的参考素材接口（`openai-videos` 默认把 data URL 转成上传文件、`openaiReference: json` 时作为 JSON 字符串，其他协议直接把 data URL 传给上游）。
- 一次生成只支持**一张**参考图：支持 `reference_image` 的模型（MiniMax H3、DashScope 参考模型、Seedance 2.x）把它作为画面元素发送，其余协议仍把它作为首帧；`last_frame`、多张参考图与 Veo 的 `referenceImages[]`（最多 3 张）暂未开放。
- `stability` 只支持图生视频；`custom-json` 的状态查询固定 GET。
- 能力勾选不能绕过接口限制：勾了 i2v 但协议不支持时仍然报错（例如 `stability` + t2v）。
