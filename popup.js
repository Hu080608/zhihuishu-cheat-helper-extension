const Billing = globalThis.ZHSBilling;
const USAGE_STATS_KEY = "usageStats";

const DEFAULTS = {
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

const apiKeyInput = document.getElementById("apiKey");
const baseUrlInput = document.getElementById("baseUrl");
const modelSelect = document.getElementById("model");
const sttEndpointInput = document.getElementById("sttEndpoint");
const sttApiKeyInput = document.getElementById("sttApiKey");
const sttModelInput = document.getElementById("sttModel");
const showFloatingPanelInput = document.getElementById("showFloatingPanel");
const statusElement = document.getElementById("status");
const saveButton = document.getElementById("save");
const testButton = document.getElementById("test");
const answerOneButton = document.getElementById("answer-one");
const autoButton = document.getElementById("auto");
const stopButton = document.getElementById("stop");
const usageCost = document.getElementById("usage-cost");
const usageCount = document.getElementById("usage-count");
const usagePrompt = document.getElementById("usage-prompt");
const usageCompletion = document.getElementById("usage-completion");
const usageCacheHit = document.getElementById("usage-cache-hit");
const usageCacheMiss = document.getElementById("usage-cache-miss");
const usageUnpriced = document.getElementById("usage-unpriced");
const usageLast = document.getElementById("usage-last");
const refreshUsageButton = document.getElementById("refresh-usage");

function setStatus(text, level = "") {
  statusElement.textContent = text;
  statusElement.className = `status ${level}`.trim();
}

function ensureModelOption(value) {
  const model = String(value || "").trim();
  if (!model) return;
  const exists = Array.from(modelSelect.options).some((option) => option.value === model);
  if (!exists) {
    const option = document.createElement("option");
    option.value = model;
    option.textContent = `${model}（当前配置）`;
    modelSelect.appendChild(option);
  }
}

function getModelForBaseUrl(model, baseUrl) {
  return Billing.migrateLegacyModel(model || DEFAULTS.deepseekModel, baseUrl || DEFAULTS.deepseekBaseUrl);
}

async function loadConfig() {
  const config = await chrome.storage.local.get(DEFAULTS);
  apiKeyInput.value = config.deepseekApiKey || "";
  baseUrlInput.value = config.deepseekBaseUrl || DEFAULTS.deepseekBaseUrl;
  const migratedModel = getModelForBaseUrl(config.deepseekModel, config.deepseekBaseUrl);
  ensureModelOption(migratedModel);
  modelSelect.value = migratedModel;
  sttEndpointInput.value = config.sttEndpoint || "";
  sttApiKeyInput.value = config.sttApiKey || "";
  sttModelInput.value = config.sttModel || DEFAULTS.sttModel;
  showFloatingPanelInput.checked = Boolean(config.showFloatingPanel);
}

async function saveConfig(showMessage = true) {
  const apiKey = apiKeyInput.value.trim();
  const baseUrl = baseUrlInput.value.trim() || DEFAULTS.deepseekBaseUrl;
  let model = modelSelect.value || DEFAULTS.deepseekModel;
  const migratedModel = getModelForBaseUrl(model, baseUrl);
  if (migratedModel !== model) {
    ensureModelOption(migratedModel);
    modelSelect.value = migratedModel;
    model = migratedModel;
  }
  const sttEndpoint = sttEndpointInput.value.trim();
  const sttApiKey = sttApiKeyInput.value.trim();
  const sttModel = sttModelInput.value.trim() || DEFAULTS.sttModel;

  if (!apiKey) {
    setStatus("请先填写 DeepSeek API Key。", "error");
    apiKeyInput.focus();
    return false;
  }

  if (sttEndpoint) {
    let sttUrl;
    try {
      sttUrl = new URL(sttEndpoint);
      if (sttUrl.protocol !== "https:") throw new Error("protocol");
    } catch (_) {
      setStatus("语音转写接口地址格式不正确，需要以 https:// 开头。", "error");
      sttEndpointInput.focus();
      return false;
    }

    // 通用转写接口需要按需申请该域名的访问权限。必须在本次点击的用户手势中调用。
    if (sttApiKey) {
      try {
        const granted = await chrome.permissions.request({
          origins: [`${sttUrl.origin}/*`]
        });
        if (!granted) {
          setStatus("未授权访问语音转写接口，听力题将无法使用。", "error");
          return false;
        }
      } catch (error) {
        setStatus(`申请语音转写接口权限失败：${error.message}`, "error");
        return false;
      }
    }
  }

  await chrome.storage.local.set({
    deepseekApiKey: apiKey,
    deepseekBaseUrl: baseUrl,
    deepseekModel: model,
    deepseekTemperature: 0.1,
    sttEndpoint,
    sttApiKey,
    sttModel,
    sttLanguage: "",
    showFloatingPanel: Boolean(showFloatingPanelInput.checked)
  });

  if (showMessage) setStatus("配置已保存。", "success");
  return true;
}

function formatInteger(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return "0";
  return Math.floor(number).toLocaleString("zh-CN");
}

function formatUsageTime(value) {
  const date = new Date(Number(value));
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
}

function renderUsage(stats) {
  const data = stats && typeof stats === "object" ? stats : Billing.emptyUsageStats();
  usageCost.textContent = Billing.formatCny(Number(data.totalCostCny) || 0, 4);
  usageCount.textContent = `${formatInteger(data.totalRequests)} 次调用`;
  usagePrompt.textContent = formatInteger(data.totalPromptTokens);
  usageCompletion.textContent = formatInteger(data.totalCompletionTokens);
  usageCacheHit.textContent = formatInteger(data.totalCacheHitTokens);
  usageCacheMiss.textContent = formatInteger(data.totalCacheMissTokens);

  const unpricedRequests = Number(data.unpricedRequests) || 0;
  if (unpricedRequests > 0) {
    const lastReason =
      data.last && !data.last.priced
        ? `（最近一次：${Billing.unpricedReasonText(data.last.unpricedReason)}）`
        : "";
    usageUnpriced.textContent = `${formatInteger(unpricedRequests)} 次调用未计入金额${lastReason}`;
    usageUnpriced.classList.remove("hidden");
  } else {
    usageUnpriced.textContent = "";
    usageUnpriced.classList.add("hidden");
  }

  if (data.last && typeof data.last === "object") {
    const time = formatUsageTime(data.last.at);
    const model = data.last.priceModel || data.last.requestedModel || "未知模型";
    const amount = data.last.priced ? Billing.formatCny(data.last.costCny, 4) : "未计价";
    usageLast.textContent = `最近：${model} · ${amount}${time ? ` · ${time}` : ""}`;
    usageLast.title = usageLast.textContent;
  } else {
    usageLast.textContent = "尚无调用记录";
    usageLast.title = "";
  }
}

async function loadUsageStats() {
  try {
    const stored = await chrome.storage.local.get(USAGE_STATS_KEY);
    renderUsage(stored[USAGE_STATS_KEY]);
  } catch (error) {
    usageCost.textContent = "—";
    usageLast.textContent = "读取用量统计失败";
    usageLast.title = String(error?.message || error);
  }
}

function getActiveTab() {
  return new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      resolve(tabs && tabs[0] ? tabs[0] : null);
    });
  });
}

function sendMessageToTab(tabId, message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response || { ok: true });
    });
  });
}

function injectContentScript(tabId) {
  return new Promise((resolve, reject) => {
    chrome.scripting.executeScript(
      { target: { tabId }, files: ["content.js"] },
      () => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve();
      }
    );
  });
}

async function sendToActiveTab(message) {
  const tab = await getActiveTab();
  if (!tab || !tab.id) {
    throw new Error("没有找到当前标签页。");
  }

  try {
    return await sendMessageToTab(tab.id, message);
  } catch (_) {
    // 页面在扩展安装前已打开时，content script 不会自动注入，这里补注入一次。
    try {
      await injectContentScript(tab.id);
      await new Promise((resolve) => setTimeout(resolve, 250));
      return await sendMessageToTab(tab.id, message);
    } catch (_) {
      throw new Error(
        "当前页面没有加载答题助手。请打开智慧树答题页并刷新一次后重试。"
      );
    }
  }
}

function testDeepSeek() {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type: "DS_TEST" }, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!response) {
        reject(new Error("后台没有响应。"));
        return;
      }
      if (!response.ok) {
        reject(new Error(response.error || "连接测试失败。"));
        return;
      }
      resolve(response.data);
    });
  });
}

saveButton.addEventListener("click", async () => {
  try {
    await saveConfig(true);
  } catch (error) {
    setStatus(`保存失败：${error.message}`, "error");
  }
});

testButton.addEventListener("click", async () => {
  if (!(await saveConfig(false))) return;

  testButton.disabled = true;
  setStatus("正在测试 DeepSeek 连接…");
  try {
    await testDeepSeek();
    await loadUsageStats();
    setStatus("连接成功，API Key 可用；本次调用已计入花费估算。", "success");
  } catch (error) {
    setStatus(`连接失败：${error.message}`, "error");
  } finally {
    testButton.disabled = false;
  }
});

answerOneButton.addEventListener("click", async () => {
  if (!(await saveConfig(false))) return;

  try {
    await sendToActiveTab({ type: "DS_ANSWER_CURRENT" });
    setStatus("已开始回答当前题，请查看页面右下角状态。");
  } catch (error) {
    setStatus(error.message, "error");
  }
});

autoButton.addEventListener("click", async () => {
  if (!(await saveConfig(false))) return;

  try {
    await sendToActiveTab({ type: "DS_START_AUTO" });
    setStatus("已开始自动答题，请查看页面右下角状态。", "success");
  } catch (error) {
    setStatus(error.message, "error");
  }
});

stopButton.addEventListener("click", async () => {
  try {
    await sendToActiveTab({ type: "DS_STOP" });
    setStatus("已发送停止指令。", "warn");
  } catch (error) {
    setStatus(error.message, "error");
  }
});

refreshUsageButton.addEventListener("click", () => {
  loadUsageStats();
});

baseUrlInput.addEventListener("change", () => {
  const model = modelSelect.value || DEFAULTS.deepseekModel;
  const migratedModel = getModelForBaseUrl(model, baseUrlInput.value.trim() || DEFAULTS.deepseekBaseUrl);
  if (migratedModel !== model) {
    ensureModelOption(migratedModel);
    modelSelect.value = migratedModel;
  }
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "DS_STATUS") {
    setStatus(message.text || "", message.level || "");
  }
  if (message?.type === "DS_STT_PROGRESS") {
    setStatus(message.text || "正在识别听力音频…", "loading");
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.usageStats) {
    renderUsage(changes.usageStats.newValue);
  }
});

loadConfig().catch((error) => {
  setStatus(`读取配置失败：${error.message}`, "error");
});
loadUsageStats();
