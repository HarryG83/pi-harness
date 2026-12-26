import { createMediaScriptSource } from './source'
import type { MediaCallScript } from './types'

/**
 * Helpers every builtin video script carries inside its own source, so each
 * script stays a single self-contained text a user can copy and edit.
 */
const VIDEO_HELPERS = String.raw`function asString(value) {
    return typeof value === "string" && value.trim() ? value.trim() : null;
}
function hasText(value) {
    return typeof value === "string" && value.trim().length > 0;
}
function normalizeStatus(raw, extra) {
    if (typeof raw !== "string") return "unknown";
    const value = raw.trim().toLowerCase();
    const states = {
        queued: ["queued", "pending", "submitted", "created", "queueing"],
        running: ["running", "in_progress", "processing", "in-progress", "generating"],
        completed: ["completed", "succeeded", "success", "succeed", "done", "finished"],
        failed: ["failed", "failure", "fail", "error", "rejected"],
        cancelled: ["cancelled", "canceled", "cancelled_by_user"],
    };
    if (extra) {
        for (const [state, list] of Object.entries(extra)) {
            states[state] = (Array.isArray(list) ? list : []).map((entry) => String(entry).toLowerCase());
        }
    }
    for (const [state, list] of Object.entries(states)) {
        if (list.includes(value)) return state;
    }
    return "unknown";
}
function progressOf(raw) {
    const value = typeof raw === "string" ? Number(raw.replace(/%$/, "")) : raw;
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    if (value < 0 || value > 100) return null;
    return Math.round(value);
}
function safeUrl(value) {
    const raw = asString(value);
    if (!raw) return null;
    try {
        const url = new URL(raw);
        if (url.protocol !== "http:" && url.protocol !== "https:") return null;
        if (url.username || url.password) return null;
        return url.toString();
    } catch {
        return null;
    }
}
function describeError(error) {
    if (!error) return "video request failed";
    if (typeof error.message === "string" && error.message) return error.message;
    return "video request failed";
}
`

/** Body codes that mean the task id does not exist upstream. */
const NOT_FOUND_CODES =
  '["failed", "failure", "fail", "error", "rejected", "not_found", "task_not_found", "task_not_exist", "invalid_task_id"]'

export const videoCallScripts: MediaCallScript[] = [
  {
    id: 'openai-videos',
    name: 'Videos 协议视频',
    description:
      'POST /videos，状态与产物：GET /videos/{id}、/videos/{id}/content\nOpenAI 视频形状；图生视频默认 JSON input_reference，可切换 multipart。',
    capability: 'video',
    source: createMediaScriptSource(
      'video',
      String.raw`${VIDEO_HELPERS}const { model, prompt, images, options, taskId, utils, config } = params;
const { seconds, size, resolution, ratio, seed } = options;
const NOT_FOUND = ${NOT_FOUND_CODES};
function notFoundCode(payload) {
    if (!payload || typeof payload !== "object") return false;
    const error = payload.error;
    const code =
        (error && typeof error === "object" ? error.code : error) ??
        payload.code ??
        payload.status_code;
    if (typeof code !== "string") return false;
    return NOT_FOUND.includes(code.trim().toLowerCase());
}
if (taskId) {
    let state;
    try {
        state = await utils.http.get("/videos/" + encodeURIComponent(taskId));
    } catch (error) {
        // New API 一类网关对不存在的任务回 400 + task_not_exist，其余 400 不代表任何事。
        if (error && error.status === 400 && notFoundCode(error.data)) {
            return { status: "failed", notFound: true, error: describeError(error) };
        }
        throw error;
    }
    if (notFoundCode(state)) {
        return { status: "failed", notFound: true, error: describeError(state.error ?? state) };
    }
    const status = normalizeStatus(state && state.status);
    const direct = safeUrl(state && (state.output?.url ?? state.url ?? state.video_url));
    const id = hasText(state && state.id) ? state.id : taskId;
    const contentUrl = utils.http.url("/videos/" + encodeURIComponent(id) + "/content");
    const error = hasText(state && state.error?.message)
        ? state.error.message
        : typeof (state && state.error) === "string"
          ? state.error
          : null;
    // 中转把自己的 /content 地址当产物地址；载荷里的临时链接只作为下载兜底。
    return {
        status,
        progress: progressOf(state && state.progress),
        result: status === "completed" ? { url: contentUrl, requiresAuth: true } : null,
        fallback: status === "completed" && direct ? { url: direct } : null,
        error,
    };
}
const fields = { model, prompt };
if (typeof seconds === "number") fields.seconds = String(seconds);
const sizeHint = size ?? resolution ?? ratio;
if (sizeHint) fields.size = sizeHint;
if (typeof seed === "number") fields.seed = seed;
const reference = images[0];
const sourceImages = params.sourceImages || [];
if (reference && (config?.openaiReference ?? "json") === "json") {
    fields.input_reference = reference;
    const created = await utils.http.post("/videos", fields);
    return { id: created && created.id, status: normalizeStatus(created && created.status) };
}
if (reference) {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, String(value));
    form.set("input_reference", await utils.toBlob(sourceImages[0] ? sourceImages[0].dataUrl : reference), "reference.png");
    const created = await utils.request({ method: "post", url: utils.http.url("/videos"), data: form });
    return { id: created && created.id, status: normalizeStatus(created && created.status) };
}
const created = await utils.http.post("/videos", fields);
return { id: created && created.id, status: normalizeStatus(created && created.status) };`,
      String.raw`const { options } = params;
if (
    options.size === undefined &&
    options.resolution !== undefined &&
    options.ratio !== undefined
) {
    return [
        "resolution and aspectRatio cannot both be sent to openai-videos; send one of them or an explicit size",
    ];
}
return [];`
    )
  },
  {
    id: 'dashscope',
    name: 'DashScope 协议视频',
    description:
      'POST /services/aigc/video-generation/video-synthesis，状态：GET /tasks/{taskId}\n万相 / 可灵 / Vidu 托管模型；异步任务统一规范。',
    capability: 'video',
    source: createMediaScriptSource(
      'video',
      String.raw`${VIDEO_HELPERS}const { model, prompt, images, options, taskId, utils } = params;
const { seconds, size, resolution, ratio, generateAudio, seed, mode } = options;
const LEGACY_IMAGE = /wanx|wan2/i;
const REFERENCE_MODEL = /(?:^|[^a-z0-9])(?:r2v|reference2video|omni)(?:[^a-z0-9]|$)|wan3[._-]?0?[._-]?video|happywan|happyhorse/i;
if (taskId) {
    const state = await utils.http.get("/tasks/" + encodeURIComponent(taskId));
    const output = (state && state.output) || {};
    const status = normalizeStatus(output.task_status);
    const code = asString(output.code ?? (state && state.code));
    const message = asString(output.message ?? (state && state.message));
    return {
        status,
        progress: progressOf(output.progress),
        result: safeUrl(output.video_url) ? { url: safeUrl(output.video_url) } : null,
        error: status === "failed" ? message ?? code ?? "Video task failed" : null,
    };
}
const parameters = {};
if (size !== undefined) parameters.size = size;
if (resolution !== undefined) parameters.resolution = resolution;
if (ratio !== undefined) parameters.ratio = ratio;
if (seconds !== undefined) parameters.duration = seconds;
if (generateAudio !== undefined) parameters.audio = generateAudio;
if (seed !== undefined) parameters.seed = seed;
const reference = images[0];
const legacy = LEGACY_IMAGE.test(model);
const referenceMode =
    mode === "reference" ? true : mode === "frames" ? false : REFERENCE_MODEL.test(model);
const media = reference
    ? legacy
        ? { img_url: reference }
        : {
              media: [
                  {
                      type: !legacy && referenceMode ? "reference_image" : "first_frame",
                      url: reference,
                  },
              ],
          }
    : {};
const created = await utils.http.post(
    "/services/aigc/video-generation/video-synthesis",
    { model, input: { prompt, ...media }, parameters },
    { headers: { "X-DashScope-Async": "enable" } }
);
return {
    id: created && created.output && created.output.task_id,
    status: normalizeStatus(created && created.output && created.output.task_status),
};`
    )
  },
  {
    id: 'volcengine',
    name: 'Seedance 协议视频',
    description:
      'POST /contents/generations/tasks，状态：GET /contents/generations/tasks/{taskId}\n豆包 / 火山方舟；参数折进 prompt 的 CLI flag。',
    capability: 'video',
    source: createMediaScriptSource(
      'video',
      String.raw`${VIDEO_HELPERS}const { model, prompt, images, options, taskId, utils } = params;
const { seconds, size, resolution, ratio, generateAudio, seed, mode } = options;
const REFERENCE_MODEL = /seedance[-_.]?[2-9](?:[^0-9]|$)/i;
if (taskId) {
    const state = await utils.http.get("/contents/generations/tasks/" + encodeURIComponent(taskId));
    const status = normalizeStatus(state && state.status);
    const url = safeUrl(state && state.content && state.content.video_url);
    return {
        status,
        progress: progressOf(state && state.progress),
        result: url ? { url } : null,
        error: asString(state && state.error?.message) ?? asString(state && state.error && typeof state.error === "string" ? state.error : null),
    };
}
const flags = [];
const dimensionSize = typeof size === "string" && /^\d{2,5}x\d{2,5}$/.test(size) ? size : undefined;
const resolutionFlag =
    typeof resolution === "string"
        ? resolution
        : typeof size === "string" && /^\d{3,4}p$/i.test(size)
          ? size
          : undefined;
if (ratio) flags.push("--ratio " + ratio);
if (dimensionSize) flags.push("--rs " + dimensionSize);
if (resolutionFlag) flags.push("--resolution " + resolutionFlag.toLowerCase());
if (seconds !== undefined) flags.push("--dur " + seconds);
if (seed !== undefined) flags.push("--seed " + seed);
if (generateAudio !== undefined) flags.push("--audio " + (generateAudio ? "true" : "false"));
const text = flags.length ? prompt + "\n" + flags.join(" ") : prompt;
const content = [{ type: "text", text }];
const reference = images[0];
if (reference) {
    const item = { type: "image_url", image_url: { url: reference } };
    if (mode === "reference" || (mode !== "frames" && REFERENCE_MODEL.test(model))) {
        item.role = "reference_image";
    }
    content.push(item);
}
const created = await utils.http.post("/contents/generations/tasks", { model, content });
return { id: created && created.id, status: normalizeStatus(created && created.status) };`
    )
  },
  {
    id: 'google',
    name: 'Veo 协议视频',
    description: 'POST /models/{model}:predictLongRunning，状态：GET /operations/{taskId}\nGoogle Veo；轮询 done 布尔。',
    capability: 'video',
    source: createMediaScriptSource(
      'video',
      String.raw`${VIDEO_HELPERS}const { model, prompt, images, options, taskId, apiKey, utils } = params;
const { seconds, size, resolution, ratio, generateAudio, seed } = options;
const sourceImages = params.sourceImages || [];
if (taskId) {
    const name = taskId.indexOf("operations/") === 0 ? taskId : "operations/" + taskId;
    const state = await utils.http.get("/" + name, { headers: { "x-goog-api-key": apiKey } });
    const done = Boolean(state && state.done === true);
    const error = asString(state && state.error?.message);
    const uri = safeUrl(
        state &&
            (state.response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri ??
                state.response?.generatedVideos?.[0]?.video?.uri)
    );
    const status = error ? "failed" : done ? "completed" : "running";
    return { status, result: uri ? { url: uri } : null, error };
}
const parameters = {};
if (seconds !== undefined) parameters.durationSeconds = seconds;
if (ratio !== undefined) parameters.aspectRatio = ratio;
if (resolution !== undefined) parameters.resolution = resolution;
if (generateAudio !== undefined) parameters.generateAudio = generateAudio;
if (seed !== undefined) parameters.seed = seed;
if (size !== undefined) parameters.size = size;
const instance = { prompt };
const dataUrl = sourceImages[0] ? sourceImages[0].dataUrl : images[0];
const match = typeof dataUrl === "string" ? /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl) : null;
if (match) instance.image = { mimeType: match[1], bytesBase64Encoded: match[2] };
const created = await utils.http.post(
    "/models/" + encodeURIComponent(model) + ":predictLongRunning",
    { instances: [instance], parameters },
    { headers: { "x-goog-api-key": apiKey } }
);
return { id: created && created.name, status: "queued" };`
    )
  },
  {
    id: 'minimax',
    name: 'MiniMax 协议视频',
    description:
      'POST /video_generation，状态：GET /query/video_generation/{taskId}\n海螺 H3；多模态 content[]，参考图带 reference_image 角色。',
    capability: 'video',
    source: createMediaScriptSource(
      'video',
      String.raw`${VIDEO_HELPERS}const { model, prompt, images, options, taskId, utils } = params;
const { seconds, size, resolution, ratio, generateAudio } = options;
if (taskId) {
    let state;
    try {
        state = await utils.http.get("/query/video_generation/" + encodeURIComponent(taskId));
    } catch (error) {
        // MiniMax 用 400 / 422 表示任务不存在，而不是 404。
        if (error && (error.status === 400 || error.status === 422)) {
            return { status: "failed", notFound: true, error: describeError(error) };
        }
        throw error;
    }
    const task = (state && state.task) || state || {};
    const status = normalizeStatus(task.status);
    return {
        status,
        result: safeUrl(task.content?.url) ? { url: safeUrl(task.content?.url) } : null,
        error: asString(task.error?.message ?? task.error?.code),
    };
}
const content = [{ type: "text", text: prompt }];
const reference = images[0];
if (reference) {
    content.push({ type: "image_url", image_url: { url: reference }, role: "reference_image" });
}
const explicitRatio =
    typeof ratio === "string"
        ? ratio
        : typeof size === "string" && /^\d{1,2}:\d{1,2}$/.test(size)
          ? size
          : undefined;
const body = {
    model,
    content,
    resolution: typeof resolution === "string" ? resolution : "768P",
    duration: typeof seconds === "number" ? seconds : 6,
    ratio: explicitRatio ?? (reference ? "adaptive" : "16:9"),
};
if (typeof generateAudio === "boolean") body.generate_audio = generateAudio;
const created = await utils.http.post("/video_generation", body);
return {
    id: (created && (created.task_id ?? created.task?.id ?? created.id)) || null,
    status: "queued",
};`
    )
  },
  {
    id: 'vidu',
    name: 'Vidu 协议视频',
    description:
      'POST /ent/v2/{text2video|img2video}，状态：GET /ent/v2/tasks/{taskId}/creations\n认证使用 Authorization: Token。',
    capability: 'video',
    source: createMediaScriptSource(
      'video',
      String.raw`${VIDEO_HELPERS}const { model, prompt, images, options, taskId, apiKey, utils } = params;
const { seconds, size, resolution, ratio, seed } = options;
const headers = { Authorization: "Token " + (apiKey || "") };
if (taskId) {
    const state = await utils.http.get("/ent/v2/tasks/" + encodeURIComponent(taskId) + "/creations", { headers });
    return {
        status: normalizeStatus(state && state.state),
        result: safeUrl(state && state.creations && state.creations[0] && state.creations[0].url)
            ? { url: safeUrl(state.creations[0].url) }
            : null,
        error: asString(state && state.err_code) ?? asString(state && state.message),
    };
}
const body = { model, prompt };
if (typeof seconds === "number") body.duration = String(seconds);
if (typeof seed === "number") body.seed = String(seed);
if (typeof resolution === "string") body.resolution = resolution;
const reference = images[0];
if (reference) body.images = [reference];
else if (ratio) body.aspect_ratio = ratio;
const created = await utils.http.post(reference ? "/ent/v2/img2video" : "/ent/v2/text2video", body, { headers });
return {
    id: (created && (created.task_id ?? created.id)) || null,
    status: normalizeStatus(created && (created.state ?? created.status)),
};`
    )
  },
  {
    id: 'runway',
    name: 'Runway 协议视频',
    description:
      'POST /{text_to_video|image_to_video}，状态：GET /tasks/{taskId}\n固定 X-Runway-Version 头；比例以像素比发送。',
    capability: 'video',
    source: createMediaScriptSource(
      'video',
      String.raw`${VIDEO_HELPERS}const { model, prompt, images, options, taskId, utils } = params;
const { seconds, size, resolution, ratio } = options;
const VERSION = { "X-Runway-Version": "2024-11-06" };
const RATIOS = {
    "16:9": "1280:720",
    "9:16": "720:1280",
    "1:1": "960:960",
    "4:3": "1104:832",
    "3:4": "832:1104",
    "21:9": "1584:672",
};
if (taskId) {
    const state = await utils.http.get("/tasks/" + encodeURIComponent(taskId), { headers: VERSION });
    return {
        status: normalizeStatus(state && state.status),
        result: safeUrl(state && state.output && state.output[0]) ? { url: safeUrl(state.output[0]) } : null,
        error: asString(state && state.failure) ?? asString(state && state.error),
    };
}
function runwayRatio() {
    if (typeof size === "string" && /^\d{2,5}x\d{2,5}$/.test(size)) return size.replace("x", ":");
    const raw =
        typeof ratio === "string"
            ? ratio
            : typeof size === "string" && /^\d{1,2}:\d{1,2}$/.test(size)
              ? size
              : undefined;
    if (raw && RATIOS[raw]) return RATIOS[raw];
    return "1280:720";
}
const body = { model, ratio: runwayRatio() };
if (typeof seconds === "number") body.duration = seconds;
const reference = images[0];
if (reference) {
    body.promptImage = reference;
    body.promptText = prompt;
} else {
    body.promptText = prompt;
}
const created = await utils.http.post(reference ? "/image_to_video" : "/text_to_video", body, {
    headers: VERSION,
});
return { id: created && created.id, status: normalizeStatus(created && created.status) };`
    )
  },
  {
    id: 'luma',
    name: 'Luma 协议视频',
    description: 'POST /generations，状态：GET /generations/{taskId}\nDream Machine；duration 带 s 后缀。',
    capability: 'video',
    source: createMediaScriptSource(
      'video',
      String.raw`${VIDEO_HELPERS}const { model, prompt, images, options, taskId, utils } = params;
const { seconds, size, resolution, ratio } = options;
if (taskId) {
    const state = await utils.http.get("/generations/" + encodeURIComponent(taskId));
    const raw = state && state.state;
    const normalized = normalizeStatus(raw);
    const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    const status = value === "dreaming" ? "running" : value === "deleted" ? "cancelled" : normalized;
    return {
        status,
        result: safeUrl(state && state.assets && state.assets.video)
            ? { url: safeUrl(state.assets.video) }
            : null,
        error: asString(state && state.failure_reason),
    };
}
const body = { model, prompt };
if (typeof resolution === "string") body.resolution = resolution;
if (typeof seconds === "number") body.duration = seconds + "s";
const rawRatio =
    typeof ratio === "string"
        ? ratio
        : typeof size === "string" && /^\d{1,2}:\d{1,2}$/.test(size)
          ? size
          : undefined;
if (rawRatio) body.aspect_ratio = rawRatio;
const reference = images[0];
if (reference) body.keyframes = { frame0: { type: "image", url: reference } };
const created = await utils.http.post("/generations", body);
return { id: created && created.id, status: normalizeStatus(created && created.state) };`
    )
  },
  {
    id: 'zhipu',
    name: '智谱 CogVideoX 协议视频',
    description: 'POST /video/generations，状态：GET /async-result/{taskId}\nCogVideoX；结果取 video_result[0].url。',
    capability: 'video',
    source: createMediaScriptSource(
      'video',
      String.raw`${VIDEO_HELPERS}const { model, prompt, images, options, taskId, utils } = params;
const { size, resolution, generateAudio } = options;
if (taskId) {
    const state = await utils.http.get("/async-result/" + encodeURIComponent(taskId));
    return {
        status: normalizeStatus(state && state.task_status),
        result: safeUrl(state && state.video_result && state.video_result[0] && state.video_result[0].url)
            ? { url: safeUrl(state.video_result[0].url) }
            : null,
        error: asString(state && state.error?.message) ?? asString(state && state.error?.code),
    };
}
const body = { model, prompt };
const reference = images[0];
if (reference) body.image_url = reference;
if (typeof generateAudio === "boolean") body.with_audio = generateAudio;
const dimension =
    typeof size === "string" && /^\d{2,5}x\d{2,5}$/.test(size)
        ? size
        : typeof resolution === "string" && /^\d{3,4}x\d{3,4}$/.test(resolution)
          ? resolution
          : undefined;
if (dimension) body.size = dimension;
const created = await utils.http.post("/video/generations", body);
return { id: created && created.id, status: normalizeStatus(created && created.task_status) };`
    )
  },
  {
    id: 'siliconflow',
    name: 'SiliconFlow 协议视频',
    description:
      'POST /video/submit，状态查询：POST /video/status（body 带 requestId）\n首帧走 images[] + role: first_frame。',
    capability: 'video',
    source: createMediaScriptSource(
      'video',
      String.raw`${VIDEO_HELPERS}const { model, prompt, images, options, taskId, utils } = params;
const { seconds, size, resolution, ratio, seed } = options;
if (taskId) {
    const state = await utils.http.post("/video/status", { requestId: taskId });
    return {
        status: normalizeStatus(state && state.status),
        result: safeUrl(state && state.results && state.results.videos && state.results.videos[0] && state.results.videos[0].url)
            ? { url: safeUrl(state.results.videos[0].url) }
            : null,
        error: asString(state && state.reason) ?? asString(state && state.message),
    };
}
const body = { model, prompt };
if (typeof resolution === "string") body.resolution = resolution;
const rawRatio =
    typeof ratio === "string"
        ? ratio
        : typeof size === "string" && /^\d{1,2}:\d{1,2}$/.test(size)
          ? size
          : undefined;
const reference = images[0];
if (rawRatio && !reference) body.ratio = rawRatio;
if (typeof seconds === "number") body.duration = seconds;
if (typeof seed === "number") body.seed = seed;
if (reference) body.images = [{ url: reference, role: "first_frame" }];
const created = await utils.http.post("/video/submit", body);
return {
    id: created && (created.requestId ?? created.id),
    status: "queued",
};`
    )
  },
  {
    id: 'stability',
    name: 'Stability 协议视频',
    description:
      'POST /image-to-video（multipart 首帧），状态/产物：GET /image-to-video/result/{taskId}\n只支持图生视频；200 直接返回视频字节。',
    capability: 'video',
    source: createMediaScriptSource(
      'video',
      String.raw`${VIDEO_HELPERS}const { model, prompt, images, options, taskId, utils } = params;
const { seed } = options;
const sourceImages = params.sourceImages || [];
if (taskId) {
    const response = await utils.request({
        method: "get",
        url: utils.http.url("/image-to-video/result/" + encodeURIComponent(taskId)),
        headers: { Accept: "video/*" },
        responseType: "status",
    });
    if (response.status === 200) {
        return {
            status: "completed",
            result: {
                url: utils.http.url("/image-to-video/result/" + encodeURIComponent(taskId)),
                requiresAuth: true,
                headers: { Accept: "video/*" },
            },
        };
    }
    return { status: "running" };
}
if (!images.length) throw new Error("The Stability video API needs a source image");
const form = new FormData();
const dataUrl = sourceImages[0] ? sourceImages[0].dataUrl : images[0];
form.set("image", await utils.toBlob(dataUrl), "reference.png");
if (typeof seed === "number") form.set("seed", String(seed));
const created = await utils.request({
    method: "post",
    url: utils.http.url("/image-to-video"),
    data: form,
});
return { id: created && created.id, status: "queued" };`,
      String.raw`const { images, sourceImages } = params;
if (!(images && images.length) && !(sourceImages && sourceImages.length)) {
    return ["The Stability video API only animates a source image; text-to-video is unavailable."];
}
return [];`
    )
  },
  {
    id: 'custom-json',
    name: '自定义 JSON 协议视频',
    description:
      '按模型媒体设置里的 customJson 映射拼路径与字段\n声明式映射（路径 / 字段 / 状态 / 产物），不写死任何厂商。',
    capability: 'video',
    source: createMediaScriptSource(
      'video',
      String.raw`${VIDEO_HELPERS}const { model, prompt, images, options, taskId, apiKey, utils, config } = params;
const { seconds, size, resolution, ratio, generateAudio, seed } = options;
const mapping = config && config.customJson;
if (!mapping) throw new Error("custom-json protocol requires a mapping");
function readPath(payload, path) {
    if (!path) return undefined;
    let cursor = payload;
    for (const segment of String(path).split(".")) {
        if (cursor === null || typeof cursor !== "object") return undefined;
        if (Array.isArray(cursor)) {
            const index = Number(segment);
            if (!Number.isInteger(index)) return undefined;
            cursor = cursor[index];
        } else {
            cursor = cursor[segment];
        }
    }
    return cursor;
}
function writePath(target, path, value) {
    const segments = String(path).split(".");
    let cursor = target;
    for (const segment of segments.slice(0, -1)) {
        const next = cursor[segment];
        if (!next || typeof next !== "object" || Array.isArray(next)) cursor[segment] = {};
        cursor = cursor[segment];
    }
    cursor[segments[segments.length - 1]] = value;
}
function authParts() {
    const headers = { ...(mapping.fixedHeaders || {}) };
    const params = {};
    if (!apiKey) return { headers, params };
    const mode = mapping.auth || "bearer";
    if (mode === "bearer") headers.Authorization = "Bearer " + apiKey;
    else if (mode === "header") headers[mapping.authName || "x-api-key"] = apiKey;
    else if (mode === "query") params[mapping.authName || "key"] = apiKey;
    return { headers, params };
}
if (taskId) {
    const parts = authParts();
    const queryPath = String(mapping.queryPath).replace("{taskId}", encodeURIComponent(taskId));
    const state = await utils.http.get(queryPath, {
        headers: parts.headers,
        params: parts.params,
        auth: false,
    });
    const status = normalizeStatus(
        mapping.response.status ? readPath(state, mapping.response.status) : undefined,
        mapping.states
    );
    const direct = safeUrl(
        mapping.response.resultUrl ? readPath(state, mapping.response.resultUrl) : undefined
    );
    const contentUrl =
        status === "completed" && !direct && taskId && mapping.contentPath
            ? utils.http.url(String(mapping.contentPath).replace("{taskId}", encodeURIComponent(taskId)))
            : null;
    return {
        status,
        progress: progressOf(
            mapping.response.progress ? readPath(state, mapping.response.progress) : undefined
        ),
        result: direct
            ? { url: direct }
            : contentUrl
              ? { url: contentUrl, requiresAuth: true }
              : null,
        error: asString(
            mapping.response.error ? readPath(state, mapping.response.error) : undefined
        ),
    };
}
const body = { ...(mapping.fixedBody || {}) };
const values = {
    model,
    prompt,
    duration: seconds,
    resolution,
    aspectRatio: ratio,
    generateAudio,
    seed,
    size,
};
const fields = mapping.fields || {};
for (const [field, path] of Object.entries(fields)) {
    if (!path) continue;
    if (field === "sourceImage") {
        writePath(body, path, images[0] ?? null);
    } else if (Object.prototype.hasOwnProperty.call(values, field)) {
        if (values[field] !== undefined) writePath(body, path, values[field]);
    }
}
const parts = authParts();
const created = await utils.http.post(mapping.createPath, body, {
    headers: parts.headers,
    params: parts.params,
    auth: false,
});
const createdStatus = mapping.response.status
    ? readPath(created, mapping.response.status)
    : undefined;
return {
    id: asString(readPath(created, mapping.response.taskId)),
    status: createdStatus !== undefined ? normalizeStatus(createdStatus, mapping.states) : "queued",
};`,
      String.raw`const { config } = params;
if (!config || !config.customJson) {
    return ["The custom-json video script needs a JSON mapping in the model media settings"];
}
return [];`
    )
  }
]
