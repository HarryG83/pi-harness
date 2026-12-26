import { createMediaScriptSource } from './source'
import type { MediaCallScript } from './types'

/**
 * Builtin image call scripts. Each one owns its upstream request shape; the
 * main process only normalizes inputs/outputs, retries transient failures and
 * enforces cancellation/timeouts.
 */
export const imageCallScripts: MediaCallScript[] = [
  {
    id: 'openai-image',
    name: 'Images 协议生图',
    description: 'POST /images/generations 或 /images/edits（JSON / multipart）\n通用 OpenAI 兼容图片接口；有参考图时走改图，gpt-image 蒙版走 multipart。',
    capability: 'image',
    source: createMediaScriptSource(
      'image',
      String.raw`const { model, prompt, images, options, baseUrl, apiKey, utils } = params;
const { size, quality, count, background, mask } = options;
const sourceImages = params.sourceImages || [];
const n = Math.max(1, Math.min(15, Math.floor(Number(count) || 1)));
const gptImage = /^(gpt-image-[\w.-]+|chatgpt-image-latest)$/i.test(model);
// 记录了像素尺寸时按 OpenAI Images API 的约束校验，避免把注定被拒的尺寸发出去。
if (size) {
    const [width, height] = String(size).split("x").map(Number);
    if (
        !Number.isInteger(width) ||
        !Number.isInteger(height) ||
        width <= 0 ||
        height <= 0 ||
        width % 16 ||
        height % 16 ||
        Math.max(width, height) > 3840 ||
        Math.max(width, height) / Math.min(width, height) > 3 ||
        width * height < 655360 ||
        width * height > 8294400
    ) {
        throw new Error("unsupported image size");
    }
}
let stepPlan = false;
try {
    const parsed = new URL(baseUrl);
    stepPlan =
        parsed.hostname.toLowerCase() === "api.stepfun.com" &&
        parsed.pathname.replace(/\/+$/, "") === "/step_plan/v1";
} catch {
    stepPlan = false;
}
const fields = { model, prompt };
if (n > 1) fields.n = n;
if (!gptImage) fields.response_format = "b64_json";
if (size) fields.size = size;
if (quality && quality !== "auto") fields.quality = quality;
if (background === "transparent") fields.background = "transparent";
if (stepPlan) {
    Object.assign(fields, { cfg_scale: 1, steps: 8, seed: 1, text_mode: false });
}
const edits = images.length > 0 || Boolean(mask);
// 官方 StepPlan 改图与 GPT Image 蒙版改图把文件作为 multipart 分片上传，
// 其余中转按 JSON 的 images[] 接收。
const multipart = edits && (stepPlan || Boolean(mask));
async function rawImage(index) {
    if (sourceImages[index]) return await utils.toBlob(sourceImages[index].dataUrl);
    return await utils.toBlob(images[index]);
}
async function send(includeResponseFormat) {
    const body = { ...fields };
    if (!includeResponseFormat) delete body.response_format;
    if (!edits) return await utils.http.post("/images/generations", body, { timeout: 600000 });
    if (multipart) {
        const form = new FormData();
        for (const [key, value] of Object.entries(body)) {
            form.set(key, String(value));
        }
        for (let index = 0; index < images.length; index += 1) {
            const blob = await rawImage(index);
            form.append(images.length > 1 ? "image[]" : "image", blob, "reference.png");
        }
        if (mask) form.set("mask", await utils.toBlob(mask), "mask.png");
        return await utils.request({ method: "post", url: utils.http.url("/images/edits"), data: form, timeout: 600000 });
    }
    const references = [];
    for (const image of images) {
        references.push({ image_url: await utils.toPublicUrl(image) });
    }
    return await utils.http.post("/images/edits", { ...body, images: references }, { timeout: 600000 });
}
let data;
try {
    data = await send(true);
} catch (error) {
    // 只接受 response_format 的上游会在带上它时直接报错；去掉该字段重发一次。
    if (!fields.response_format || !/response_format/i.test(String(error && error.message))) throw error;
    data = await send(false);
}
if (!data || data.error || (data.code !== undefined && data.code !== 0)) {
    const detail = typeof data?.error === "string" ? data.error : data?.error?.message || data?.message;
    throw new Error(detail ? "image request failed: " + detail : "image request failed");
}
const items = Array.isArray(data.data)
    ? data.data
    : Array.isArray(data.images)
      ? data.images
      : Array.isArray(data.results)
        ? data.results
        : [];
if (!items.length) throw new Error("image request failed: no image data");
return items.map((item) => {
    if (typeof item === "string") return item;
    const output = {};
    if (item && item.b64_json) output.b64_json = item.b64_json;
    if (item && item.url) output.url = item.url;
    if (item && item.revised_prompt) output.revised_prompt = item.revised_prompt;
    return output;
});`
    )
  },
  {
    id: 'openai-responses-image',
    name: 'Responses 图像工具生图',
    description: 'POST /responses\n通过 image_generation 工具让主线模型出图，参考图作为 input_image 传入。',
    capability: 'image',
    source: createMediaScriptSource(
      'image',
      String.raw`const { model, prompt, images, utils } = params;
const tool = {
    model,
    tools: [{ type: "image_generation" }],
    tool_choice: { type: "image_generation" },
};
let input = prompt;
if (images.length) {
    const content = [{ type: "input_text", text: prompt }];
    for (const image of images) {
        content.push({ type: "input_image", image_url: await utils.toPublicUrl(image) });
    }
    input = [{ role: "user", content }];
}
const data = await utils.http.post("/responses", { ...tool, input }, { timeout: 600000 });
if (!data || data.error) throw new Error("image request failed");
const output = Array.isArray(data.output) ? data.output : [];
const item = output.find(
    (entry) => entry && entry.type === "image_generation_call" && typeof entry.result === "string" && entry.result
);
if (!item) throw new Error("image request failed: no image data");
return [
    {
        b64_json: item.result,
        ...(item.revised_prompt ? { revised_prompt: item.revised_prompt } : {}),
    },
];`
    )
  },
  {
    id: 'gemini-image',
    name: 'Gemini 协议生图',
    description: 'POST /v1beta/models/{model}:generateContent\n支持多图参考；按数量并发请求，比例映射到最接近的支持档位。',
    capability: 'image',
    source: createMediaScriptSource(
      'image',
      String.raw`const { model, prompt, images, baseUrl, apiKey, options, utils } = params;
const { count, ratio, resolution, size } = options;
const root = baseUrl.replace(/\/+$/, "").replace(/\/v1(?:beta)?$/, "") + "/v1beta";
const parts = [{ text: prompt }];
for (const image of images) {
    const [header, data] = (await utils.toDataUrl(image)).split(",");
    parts.push({
        inlineData: {
            mimeType: header.slice(5, -7),
            data,
        },
    });
}
const supportedRatios = ["1:1", "1:4", "1:8", "2:3", "3:2", "3:4", "4:1", "4:3", "4:5", "5:4", "8:1", "9:16", "16:9", "21:9"];
let aspectRatio;
if (ratio) {
    const [width, height] = String(ratio).split(":").map(Number);
    const target = width / height;
    aspectRatio = supportedRatios.reduce((best, item) => {
        const [currentWidth, currentHeight] = item.split(":").map(Number);
        const [bestWidth, bestHeight] = best.split(":").map(Number);
        return Math.abs(currentWidth / currentHeight - target) < Math.abs(bestWidth / bestHeight - target) ? item : best;
    });
}
let imageSize = resolution;
if (!imageSize && size) {
    const edge = Math.max(...String(size).split("x").map(Number));
    imageSize = edge <= 768 ? "512" : edge <= 1536 ? "1K" : edge <= 3072 ? "2K" : "4K";
}
const total = Math.max(1, Math.min(15, Math.floor(Number(count) || 1)));
const results = await Promise.all(
    Array.from({ length: total }, async () => {
        const data = await utils.request({
            method: "post",
            url: root + "/models/" + encodeURIComponent(model.replace(/^models\//, "")) + ":generateContent",
            headers: { "x-goog-api-key": apiKey },
            timeout: 600000,
            data: {
                contents: [
                    {
                        role: "user",
                        parts,
                    },
                ],
                generationConfig: {
                    responseModalities: ["TEXT", "IMAGE"],
                    imageConfig: {
                        ...(aspectRatio ? { aspectRatio } : {}),
                        ...(imageSize ? { imageSize: String(imageSize).toUpperCase() } : {}),
                    },
                },
            },
        });
        if (data.error || data.promptFeedback?.blockReason) {
            throw new Error("image request failed");
        }
        return data.candidates
            .flatMap((candidate) => candidate.content.parts)
            .flatMap((part) => {
                const inline = part.inlineData || part.inline_data;
                if (inline) {
                    return ["data:" + (inline.mimeType || inline.mime_type) + ";base64," + inline.data];
                }
                return part.fileData?.fileUri ? [part.fileData.fileUri] : [];
            });
    })
);
return results.flat();`
    )
  },
  {
    id: 'grok-image',
    name: 'Grok 协议生图',
    description: 'POST /images/generations 或 /images/edits（JSON）\n支持单图、多图参考；质量选自动、低、中、高。',
    capability: 'image',
    source: createMediaScriptSource(
      'image',
      String.raw`const { model, prompt, images, options, utils } = params;
const { size, ratio, resolution, quality, count } = options;
const total = Math.max(1, Math.min(15, Math.floor(Number(count) || 1)));
const data = {
    model,
    prompt,
    n: total,
    response_format: "url",
};
if (ratio) {
    data.aspect_ratio = ratio;
}
if (resolution) {
    data.resolution = String(resolution).toLowerCase();
}
if (quality && quality !== "auto") {
    data.quality = quality;
}
if (size) {
    data.size = size;
}
if (images.length) {
    const references = [];
    for (const source of images) {
        references.push({
            type: "image_url",
            url: String(source).startsWith("blob:") ? await utils.toDataUrl(source) : source,
        });
    }
    if (references.length === 1) {
        data.image = references[0];
    } else {
        data.images = references;
    }
}
const result = await utils.http.post(images.length ? "/images/edits" : "/images/generations", data, { timeout: 600000 });
if (!result || result.error) {
    throw new Error("image request failed");
}
return (result.data || []).map((entry) => ({ url: entry.url }));`
    )
  }
]
