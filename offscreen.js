/**
 * 本地语音识别（Offscreen Document）。
 *
 * 使用随扩展打包的 Whisper tiny.en（ONNX 量化版）和 ONNX Runtime Web，
 * 在浏览器本机把整段听力音频转成文字，不需要额外的语音转写账号或 API Key。
 */

import { env, pipeline } from "./vendor/transformers.web.min.js";

const MODEL_ID = "local/whisper-tiny.en";
const SAMPLE_RATE = 16000;

// 所有文件都从扩展自身读取，不访问 Hugging Face 等远程模型地址。
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = new URL("./vendor/models/", import.meta.url).href;
env.useBrowserCache = false;
env.backends.onnx.wasm.wasmPaths = new URL("./vendor/", import.meta.url).href;
env.backends.onnx.wasm.numThreads = 1;

let transcriberPromise = null;
let transcribeQueue = Promise.resolve();
let lastLoadPercent = -10;

function sendProgress(text) {
  try {
    chrome.runtime.sendMessage({ type: "DS_STT_PROGRESS", text }).catch(() => {});
  } catch (_) {
    // 弹窗未打开或后台正在重启时忽略进度通知
  }
}

async function getTranscriber() {
  if (!transcriberPromise) {
    transcriberPromise = (async () => {
      sendProgress("正在加载本地语音模型（首次约需几秒）…");
      try {
        const transcriber = await pipeline(
          "automatic-speech-recognition",
          MODEL_ID,
          {
            dtype: "q8",
            device: "wasm",
            progress_callback: (info) => {
              if (info?.status !== "progress") return;
              if (!Number.isFinite(info.progress)) return;
              const percent = Math.round(info.progress);
              if (percent >= lastLoadPercent + 10) {
                lastLoadPercent = percent;
                sendProgress(`正在加载本地语音模型 ${percent}%…`);
              }
            }
          }
        );
        return transcriber;
      } catch (error) {
        transcriberPromise = null;
        console.error("[DeepSeek Helper] 加载本地语音模型失败", error);
        throw new Error(
          `本地语音模型加载失败：${String(error?.message || error)}。请确认扩展已完整解压/安装（vendor 目录不能缺失）。`
        );
      }
    })();
  }
  return transcriberPromise;
}

async function fetchAndDecodeAudio(audioUrl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180000);
  let buffer;
  try {
    const response = await fetch(audioUrl, {
      credentials: "include",
      signal: controller.signal
    });
    if (!response.ok) {
      throw new Error(`下载听力音频失败（HTTP ${response.status}）。`);
    }
    buffer = await response.arrayBuffer();
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new Error("下载听力音频超时，请检查网络后重试。");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }

  if (!buffer || buffer.byteLength === 0) {
    throw new Error("没有下载到听力音频内容。");
  }

  sendProgress("正在解码听力音频（本地处理）…");
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) {
    throw new Error("当前浏览器不支持音频解码，请升级浏览器后再使用本地语音识别。");
  }

  const context = new AudioContextClass({ sampleRate: SAMPLE_RATE });
  let decoded;
  try {
    decoded = await context.decodeAudioData(buffer);
  } catch (error) {
    throw new Error(`听力音频解码失败：${String(error?.message || error)}`);
  } finally {
    try {
      await context.close();
    } catch (_) {
      // ignore
    }
  }

  if (!decoded || !decoded.length) {
    throw new Error("听力音频中没有可解码的声音内容。");
  }

  // 单声道直接使用；立体声在第一条声道上原地混合，避免额外分配一大块内存。
  const mono = decoded.getChannelData(0);
  if (decoded.numberOfChannels > 1) {
    const right = decoded.getChannelData(1);
    for (let index = 0; index < mono.length; index += 1) {
      mono[index] = (mono[index] + right[index]) / 2;
    }
  }
  return mono;
}

async function transcribeLocally(audioUrl) {
  if (!audioUrl) throw new Error("没有找到听力音频地址。");

  const transcriber = await getTranscriber();
  const audio = await fetchAndDecodeAudio(audioUrl);
  const seconds = Math.round(audio.length / SAMPLE_RATE);
  const durationText =
    seconds >= 60 ? `约 ${Math.max(1, Math.round(seconds / 60))} 分钟` : `约 ${Math.max(1, seconds)} 秒`;
  sendProgress(
    `正在本地识别听力音频（${durationText}，请保持页面打开）…`
  );

  try {
    const output = await transcriber(audio, {
      chunk_length_s: 30,
      stride_length_s: 5,
      return_timestamps: false
    });
    const rawText = Array.isArray(output)
      ? output.map((item) => item?.text || "").join(" ")
      : String(output?.text || "");
    const text = rawText.replace(/\s+/g, " ").trim();
    if (!text) {
      throw new Error("本地语音识别没有返回文本。音频中可能没有可识别的英语语音。");
    }
    return { text };
  } catch (error) {
    if (String(error?.message || "").startsWith("本地语音识别没有返回文本")) throw error;
    console.error("[DeepSeek Helper] 本地语音识别失败", error);
    throw new Error(`本地语音识别失败：${String(error?.message || error)}`);
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "DS_LOCAL_TRANSCRIBE") return false;

  // 模型一次只处理一个音频，避免并发推理争抢内存。
  transcribeQueue = transcribeQueue
    .catch(() => {})
    .then(async () => {
      try {
        const data = await transcribeLocally(message.audioUrl);
        sendResponse({ ok: true, data });
      } catch (error) {
        console.error("[DeepSeek Helper] 本地语音识别失败", error);
        sendResponse({ ok: false, error: String(error?.message || error) });
      }
    });
  return true;
});

console.info("[DeepSeek Helper] 本地语音识别服务已加载");
