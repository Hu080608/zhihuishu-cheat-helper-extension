/**
 * DeepSeek API 代理。
 *
 * 所有 API Key 读取和网络请求都在扩展的后台 Service Worker 中完成，
 * 避免把 Key 暴露给网页本身，也可以绕开网页的 CORS 限制。
 */

importScripts("billing.js");

const Billing = globalThis.ZHSBilling;
const USAGE_STATS_KEY = "usageStats";

const DEFAULT_CONFIG = {
  deepseekApiKey: "",
  deepseekBaseUrl: "https://api.deepseek.com",
  deepseekModel: "deepseek-flash",
  deepseekTemperature: 0.1,
  sttEndpoint: "",
  sttApiKey: "",
  sttModel: "whisper-1",
  sttLanguage: "",
  showFloatingPanel: false
};

const SYSTEM_PROMPT = `你是一名严谨的答题助手。请根据题目和选项独立作答。
只输出一个合法的 JSON 对象，不要输出 Markdown 代码块，不要输出 JSON 以外的任何文字。

有选项的题目，输出格式：
{"answer":"A","explanation":"简要理由"}
多选时 answer 使用连续字母，例如 "AC"；判断题按选项字母作答。

没有选项的填空题/简答题，输出格式：
{"answer":"答案文本","blanks":["第一空答案","第二空答案"],"explanation":"简要理由"}
只有一个空时 blanks 可以省略。blanks 数组必须与题目中的空一一对应。

填空题额外要求：
1. 页面给出空数时，blanks 数组长度必须严格等于空数，按题目中空格的先后顺序排列。
2. 选词填空/完形填空如果要求填选项字母，blanks 中只填大写字母，不要填单词。
3. 如果多个空共用一组词库，确保每个词只使用一次，除非题目明确允许重复。

听力题额外要求：
1. 用户消息中会提供整段音频的转写文本（可能包含多道小题及朗读出来的问题）。
2. 请根据当前题号、选项和转写内容，找到对应的小题并作答。
3. 转写可能有识别错误，请结合选项和上下文判断。即使页面没有显示完整问题，也要根据转写中朗读的问题选出最可能的选项。

必须包含 answer 字段。不要编造题目中不存在的选项。`;

chrome.runtime.onInstalled.addListener(async () => {
  const current = await chrome.storage.local.get(DEFAULT_CONFIG);
  // 官方接口已停用旧模型名；自定义兼容网关保持原样。
  current.deepseekModel = Billing.migrateLegacyModel(
    current.deepseekModel,
    current.deepseekBaseUrl
  );
  await chrome.storage.local.set(current);
});

function normalizeBaseUrl(value) {
  return String(value || DEFAULT_CONFIG.deepseekBaseUrl)
    .trim()
    .replace(/\/+$/, "");
}

function errorMessageFromBody(body, status) {
  try {
    const data = JSON.parse(body);
    const message = data?.error?.message || data?.message;
    if (message) return `${message}（HTTP ${status}）`;
  } catch (_) {
    // 忽略非 JSON 错误体
  }
  return `DeepSeek 接口请求失败（HTTP ${status}）`;
}

async function recordDeepSeekUsage(options) {
  const event = Billing.calculateUsageEvent(options);
  try {
    const stored = await chrome.storage.local.get(USAGE_STATS_KEY);
    const next = Billing.applyUsageEvent(stored[USAGE_STATS_KEY], event);
    await chrome.storage.local.set({ [USAGE_STATS_KEY]: next });
    return next;
  } catch (error) {
    // 统计失败不能影响正常答题；官方平台账单仍是最终依据。
    console.warn("[DeepSeek Helper] 保存花费统计失败", error);
    return null;
  }
}

async function requestDeepSeek(config, messages, useJsonMode) {
  if (!config.deepseekApiKey) {
    throw new Error("尚未配置 DeepSeek API Key，请点击扩展图标填写。");
  }

  const url = `${normalizeBaseUrl(config.deepseekBaseUrl)}/chat/completions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120000);

  const requestedModel = Billing.migrateLegacyModel(
    config.deepseekModel || DEFAULT_CONFIG.deepseekModel,
    config.deepseekBaseUrl
  );
  const body = {
    model: requestedModel,
    messages,
    temperature: Number(config.deepseekTemperature ?? DEFAULT_CONFIG.deepseekTemperature),
    max_tokens: 1600,
    stream: false
  };

  // 官方新模型默认开启思考模式；答题场景关闭以降低等待时间和费用。
  // 自定义网关可能不认识该参数，因此只在官方地址发送。
  if (Billing.isOfficialDeepSeekBase(config.deepseekBaseUrl)) {
    body.thinking = { type: "disabled" };
  }

  if (useJsonMode) {
    body.response_format = { type: "json_object" };
  }

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${config.deepseekApiKey}`
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });

    const responseText = await response.text();

    if (!response.ok) {
      const error = new Error(errorMessageFromBody(responseText, response.status));
      error.status = response.status;
      error.responseText = responseText;
      throw error;
    }

    let data;
    try {
      data = JSON.parse(responseText);
    } catch (_) {
      throw new Error("DeepSeek 返回了无法解析的响应。");
    }

    await recordDeepSeekUsage({
      requestedModel,
      responseModel: data?.model,
      usage: data?.usage,
      baseUrl: config.deepseekBaseUrl,
      timestamp: Date.now()
    });

    const content = data?.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error("DeepSeek 没有返回答案内容。");
    }

    return {
      content,
      reasoningContent: data?.choices?.[0]?.message?.reasoning_content || "",
      model: data?.model || body.model,
      usage: data?.usage || null
    };
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error("DeepSeek 请求超时，请稍后重试。");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function buildQuestionMessages(question) {
  const lines = [];
  lines.push(`题型：${question.type || "未知"}`);

  if (question.context) {
    lines.push("相关材料 / 公共说明：");
    lines.push(question.context);
  }

  if (question.transcript) {
    lines.push("");
    lines.push("听力音频转写（整段音频，可能包含多道小题）：");
    lines.push(question.transcript);
    lines.push("请只回答当前题号对应的小题。");
  }

  if (question.number) lines.push(`当前题号：${question.number}`);
  const subNumber = String(question.number || "").match(/\.(\d+)$/);
  if (question.transcript && subNumber) {
    lines.push(`当前题号末段为第 ${Number(subNumber[1])} 个小题，音频中可能朗读为 Question ${Number(subNumber[1])}。`);
  }
  lines.push(`当前题目：${question.question || ""}`);

  if (Array.isArray(question.options) && question.options.length > 0) {
    lines.push("选项：");
    for (const option of question.options) {
      lines.push(`${option.letter}. ${option.text}`);
    }
  }

  if (Number(question.blankCount) > 0) {
    lines.push(`页面空数：${question.blankCount}`);
    lines.push(
      `这是一道填空题，请在 blanks 数组中按顺序返回 ${question.blankCount} 个答案。`
    );
  }

  lines.push("请直接给出答案，并严格按系统要求的 JSON 格式返回。");

  return [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: lines.join("\n") }
  ];
}

async function askDeepSeek(question) {
  const stored = await chrome.storage.local.get(DEFAULT_CONFIG);
  const config = { ...DEFAULT_CONFIG, ...stored };
  const messages = buildQuestionMessages(question);

  try {
    // 优先使用 JSON 模式；部分模型/接口版本不支持时自动降级重试。
    return await requestDeepSeek(config, messages, true);
  } catch (error) {
    const message = String(error?.message || "");
    const mayNotSupportJsonMode =
      error?.status === 400 &&
      /response_format|json|unsupported|invalid/i.test(message);

    if (!mayNotSupportJsonMode) throw error;
    return requestDeepSeek(config, messages, false);
  }
}

async function testDeepSeekConnection() {
  const stored = await chrome.storage.local.get(DEFAULT_CONFIG);
  const config = { ...DEFAULT_CONFIG, ...stored };

  return requestDeepSeek(
    config,
    [
      { role: "system", content: "只输出一个 JSON 对象。" },
      { role: "user", content: '请回复 {"ok":true}，不要输出其他内容。' }
    ],
    true
  );
}

const MAX_AUDIO_BYTES = 24 * 1024 * 1024;
const inFlightTranscriptions = new Map();
const OFFSCREEN_DOCUMENT_PATH = "offscreen.html";
let creatingOffscreenDocument = null;
let sttTargetTabId = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function ensureOffscreenDocument() {
  const url = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [url]
  });
  if (contexts.length > 0) return;

  if (!creatingOffscreenDocument) {
    creatingOffscreenDocument = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_DOCUMENT_PATH,
        reasons: ["WORKERS"],
        justification: "在浏览器本地运行 Whisper 模型，为听力题转写音频。"
      })
      .finally(() => {
        creatingOffscreenDocument = null;
      });
  }
  await creatingOffscreenDocument;
}

async function sendToOffscreen(message) {
  let lastError = null;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = await chrome.runtime.sendMessage(message);
      if (response && typeof response === "object") return response;
    } catch (error) {
      lastError = error;
    }
    await sleep(250);
  }
  throw new Error(
    `本地语音识别服务启动失败：${lastError?.message || "后台没有响应，请重新加载扩展后重试。"}`
  );
}

async function transcribeLocalAudio(audioUrl) {
  await ensureOffscreenDocument();
  let response;
  try {
    response = await sendToOffscreen({ type: "DS_LOCAL_TRANSCRIBE", audioUrl });
  } catch (error) {
    const message = String(error?.message || error);
    throw new Error(/^本地语音/.test(message) ? message : `本地语音识别失败：${message}`);
  }
  if (!response?.ok) {
    throw new Error(response?.error || "本地语音识别失败。");
  }
  const text = String(response.data?.text || "").trim();
  if (!text) throw new Error("本地语音识别没有返回文本。");
  return text;
}

function normalizeSttEndpoint(value) {
  const endpoint = String(value || "").trim().replace(/\/+$/, "");
  if (!endpoint) return "";
  if (/\/audio\/transcriptions$/i.test(endpoint)) return endpoint;
  if (/\/v\d+$/i.test(endpoint)) return `${endpoint}/audio/transcriptions`;
  return endpoint;
}

function sttCacheKey(audioUrl) {
  try {
    const url = new URL(audioUrl);
    return `${url.origin}${url.pathname}`;
  } catch (_) {
    return String(audioUrl);
  }
}

async function getTranscriptCache(key) {
  const stored = await chrome.storage.local.get("sttCache");
  const cache = stored.sttCache;
  const entry = cache && typeof cache === "object" ? cache[key] : null;
  return entry && entry.text ? entry.text : "";
}

async function setTranscriptCache(key, text) {
  const stored = await chrome.storage.local.get("sttCache");
  const cache =
    stored.sttCache && typeof stored.sttCache === "object" ? stored.sttCache : {};
  cache[key] = { text, updatedAt: Date.now() };
  const newest = Object.fromEntries(
    Object.entries(cache)
      .sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0))
      .slice(0, 8)
  );
  await chrome.storage.local.set({ sttCache: newest });
}

function sttErrorMessageFromBody(body, status) {
  try {
    const data = JSON.parse(body);
    const message = data?.error?.message || data?.message || data?.detail;
    if (message) return `语音转写失败：${message}（HTTP ${status}）`;
  } catch (_) {
    // 忽略非 JSON 错误体
  }
  return `语音转写接口请求失败（HTTP ${status}）`;
}

async function transcribeAudioInner(audioUrl, cacheKey) {
  const stored = await chrome.storage.local.get(DEFAULT_CONFIG);
  const config = { ...DEFAULT_CONFIG, ...stored };
  const endpoint = normalizeSttEndpoint(config.sttEndpoint);

  if (!endpoint) {
    // 默认使用随扩展打包的本地 Whisper，无需任何语音转写配置。
    return { text: await transcribeLocalAudio(audioUrl), engine: "local" };
  }
  if (!config.sttApiKey) {
    throw new Error("尚未填写语音转写 API Key，请打开扩展弹窗配置。");
  }

  // 下载页面中的音频。首次转写可能需要几十秒到数分钟，之后会使用本地缓存。
  const audioController = new AbortController();
  const audioTimer = setTimeout(() => audioController.abort(), 180000);
  let audioBlob;
  try {
    const audioResponse = await fetch(audioUrl, {
      credentials: "include",
      signal: audioController.signal
    });
    if (!audioResponse.ok) {
      throw new Error(`下载听力音频失败（HTTP ${audioResponse.status}）。`);
    }
    audioBlob = await audioResponse.blob();
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new Error("下载听力音频超时，请检查网络后重试。");
    }
    throw error;
  } finally {
    clearTimeout(audioTimer);
  }

  if (!audioBlob || audioBlob.size === 0) {
    throw new Error("没有下载到听力音频内容。");
  }
  if (audioBlob.size > MAX_AUDIO_BYTES) {
    throw new Error(
      `听力音频约 ${(audioBlob.size / 1024 / 1024).toFixed(1)} MB，超过当前 24 MB 的转写上限。请改用支持更大文件的语音转写接口。`
    );
  }

  const form = new FormData();
  const fileName = (() => {
    try {
      return new URL(audioUrl).pathname.split("/").pop() || "audio.mp3";
    } catch (_) {
      return "audio.mp3";
    }
  })();
  form.append("file", audioBlob, fileName);
  form.append("model", config.sttModel || DEFAULT_CONFIG.sttModel);
  form.append("response_format", "json");
  if (String(config.sttLanguage || "").trim()) {
    form.append("language", String(config.sttLanguage).trim());
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 600000);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.sttApiKey}` },
      body: form,
      signal: controller.signal
    });
    const responseText = await response.text();
    if (!response.ok) {
      throw new Error(sttErrorMessageFromBody(responseText, response.status));
    }

    let data = null;
    try {
      data = JSON.parse(responseText);
    } catch (_) {
      // 部分兼容接口直接返回纯文本
    }
    const text = String(
      (typeof data === "string" ? data : "") ||
        data?.text ||
        data?.transcription ||
        data?.transcript ||
        data?.result ||
        data?.data?.text ||
        (data ? "" : responseText) ||
        ""
    ).trim();
    if (!text) {
      throw new Error("语音转写接口没有返回文本。");
    }
    return { text, engine: "remote" };
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new Error("语音转写超时，请稍后重试。");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function transcribeAudio(audioUrl) {
  if (!audioUrl) throw new Error("没有找到听力音频地址。");
  const cacheKey = sttCacheKey(audioUrl);
  const cached = await getTranscriptCache(cacheKey);
  if (cached) {
    return { text: cached, cached: true };
  }

  if (!inFlightTranscriptions.has(cacheKey)) {
    const task = (async () => {
      const result = await transcribeAudioInner(audioUrl, cacheKey);
      await setTranscriptCache(cacheKey, result.text);
      return result;
    })();
    inFlightTranscriptions.set(cacheKey, task);
    task.finally(() => inFlightTranscriptions.delete(cacheKey)).catch(() => {});
  }

  const result = await inFlightTranscriptions.get(cacheKey);
  return { text: result.text, cached: false, engine: result.engine };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "DS_ASK") {
    askDeepSeek(message.question)
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => {
        console.error("[DeepSeek Helper]", error);
        sendResponse({ ok: false, error: String(error?.message || error) });
      });
    return true;
  }

  if (message?.type === "DS_TEST") {
    testDeepSeekConnection()
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (message?.type === "DS_TRANSCRIBE") {
    if (sender?.tab?.id != null) sttTargetTabId = sender.tab.id;
    transcribeAudio(message.audioUrl)
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => {
        console.error("[DeepSeek Helper] 语音转写", error);
        sendResponse({ ok: false, error: String(error?.message || error) });
      });
    return true;
  }

  if (message?.type === "DS_STT_PROGRESS") {
    if (sttTargetTabId != null) {
      chrome.tabs
        .sendMessage(sttTargetTabId, { type: "DS_STT_PROGRESS", text: message.text })
        .catch(() => {});
    }
    return false;
  }

  return false;
});
