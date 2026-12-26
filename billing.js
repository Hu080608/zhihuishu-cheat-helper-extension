/**
 * DeepSeek 用量与花费估算。
 *
 * 官方账单是最终依据；这里只根据每次响应中的 usage 和公开单价做本地估算。
 * 单价来源：https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
 * 核对日期：2026-12-26
 */
(function initBilling(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.ZHSBilling = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createBilling() {
  "use strict";

  const PRICING_URL = "https://api-docs.deepseek.com/zh-cn/quick_start/pricing/";
  const PRICING_CHECKED_ON = "2026-12-26";
  const MILLION = 1000000;

  // 单位：人民币元 / 百万 tokens。official Chinese price list checked on 2026-12-26.
  const MODEL_PRICES = {
    "deepseek-flash": {
      label: "deepseek-flash",
      peak: { cacheHit: 0.04, cacheMiss: 2, output: 8 },
      offPeak: { cacheHit: 0.02, cacheMiss: 1, output: 4 }
    },
    "deepseek-v4-pro": {
      label: "deepseek-v4-pro",
      peak: { cacheHit: 0.3, cacheMiss: 9, output: 27 },
      offPeak: { cacheHit: 0.15, cacheMiss: 4.5, output: 13.5 }
    }
  };

  // 官方说明：以下旧名称暂时路由到 Flash，并按 Flash 价格计费。
  const MODEL_ALIASES = {
    "deepseek-v4-flash": "deepseek-flash",
    "deepseek-v4-flash-vision-exp": "deepseek-flash"
  };

  // 官方接口已于 2026-07-24 停止旧名称；打开弹窗或发起请求时自动迁移。
  // 自定义 API 网关可能仍使用旧名称，因此只对官方地址做迁移。
  const LEGACY_MODEL_MIGRATIONS = {
    "deepseek-chat": "deepseek-flash",
    "deepseek-reasoner": "deepseek-v4-pro"
  };

  const UNPRICED_REASON_LABELS = {
    "missing-usage": "接口未返回 usage",
    "custom-base-url": "非官方 API 地址",
    "unknown-model": "模型不在内置价目表"
  };

  function normalizeModel(value) {
    const key = String(value || "").trim().toLowerCase();
    if (MODEL_PRICES[key]) return key;
    return MODEL_ALIASES[key] || null;
  }

  function isOfficialDeepSeekBase(baseUrl) {
    try {
      const url = new URL(baseUrl || "https://api.deepseek.com");
      return url.protocol === "https:" && url.hostname.toLowerCase() === "api.deepseek.com";
    } catch (_) {
      return false;
    }
  }

  function migrateLegacyModel(model, baseUrl) {
    const key = String(model || "").trim();
    if (isOfficialDeepSeekBase(baseUrl) && LEGACY_MODEL_MIGRATIONS[key]) {
      return LEGACY_MODEL_MIGRATIONS[key];
    }
    return key;
  }

  /**
   * 官方高峰时段（北京时间，周一至周五）：09:00-12:00、14:00-18:00。
   * 其余时段及周末为空闲时段。法定节假日未单独排除，金额为估算值。
   */
  function isPeakTime(timestamp) {
    const date = new Date(Number(timestamp));
    if (!Number.isFinite(date.getTime())) throw new TypeError("时间戳无效");
    const beijing = new Date(date.getTime() + 8 * 60 * 60 * 1000);
    const day = beijing.getUTCDay();
    if (day === 0 || day === 6) return false;
    const minutes = beijing.getUTCHours() * 60 + beijing.getUTCMinutes();
    return (minutes >= 9 * 60 && minutes < 12 * 60) ||
      (minutes >= 14 * 60 && minutes < 18 * 60);
  }

  function toTokenCount(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
  }

  function hasNumericField(object, key) {
    return Boolean(object) && object[key] != null && Number.isFinite(Number(object[key]));
  }

  function extractUsage(raw) {
    if (!raw || typeof raw !== "object") return null;
    const details = raw.prompt_tokens_details;
    const hasKnownField =
      ["prompt_tokens", "completion_tokens", "total_tokens",
        "prompt_cache_hit_tokens", "prompt_cache_miss_tokens"].some((key) =>
        hasNumericField(raw, key)
      ) || hasNumericField(details, "cached_tokens");
    if (!hasKnownField) return null;

    const promptTokens = toTokenCount(raw.prompt_tokens);
    const completionTokens = toTokenCount(raw.completion_tokens);
    let cacheHitTokens = toTokenCount(
      hasNumericField(raw, "prompt_cache_hit_tokens")
        ? raw.prompt_cache_hit_tokens
        : details?.cached_tokens
    );
    const cacheMissTokens = hasNumericField(raw, "prompt_cache_miss_tokens")
      ? toTokenCount(raw.prompt_cache_miss_tokens)
      : Math.max(promptTokens - cacheHitTokens, 0);
    if (cacheHitTokens > promptTokens && promptTokens > 0) cacheHitTokens = promptTokens;
    const normalizedPromptTokens = promptTokens || cacheHitTokens + cacheMissTokens;
    const totalTokens = toTokenCount(raw.total_tokens) || normalizedPromptTokens + completionTokens;

    return {
      promptTokens: normalizedPromptTokens,
      completionTokens,
      totalTokens,
      cacheHitTokens,
      cacheMissTokens
    };
  }

  function roundCny(value) {
    return Math.round((Number(value) + Number.EPSILON) * 1e8) / 1e8;
  }

  /**
   * 将一次成功的 API 响应转换成可累加的统计事件。
   * 即使缺少 usage、使用自定义地址或未知模型，也会生成事件：只增加调用次数，
   * 不增加金额，并在 unpricedReason 中说明原因。
   */
  function calculateUsageEvent(options) {
    const opts = options || {};
    const timestamp = opts.timestamp == null ? Date.now() : Number(opts.timestamp);
    const requestedModel = String(opts.requestedModel || opts.responseModel || "").trim() || "unknown";
    const responseModel = String(opts.responseModel || requestedModel);
    const tokens = extractUsage(opts.usage);
    const priceModel = normalizeModel(requestedModel);

    let unpricedReason = null;
    if (!tokens) unpricedReason = "missing-usage";
    else if (!isOfficialDeepSeekBase(opts.baseUrl)) unpricedReason = "custom-base-url";
    else if (!priceModel) unpricedReason = "unknown-model";

    let peak = null;
    let costCny = null;
    if (!unpricedReason) {
      peak = isPeakTime(timestamp);
      const price = MODEL_PRICES[priceModel][peak ? "peak" : "offPeak"];
      costCny = roundCny(
        (tokens.cacheHitTokens * price.cacheHit +
          tokens.cacheMissTokens * price.cacheMiss +
          tokens.completionTokens * price.output) / MILLION
      );
    }

    return {
      at: timestamp,
      requestedModel,
      responseModel,
      priceModel,
      peak,
      priced: costCny !== null,
      costCny,
      unpricedReason,
      tokens: tokens || {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        cacheHitTokens: 0,
        cacheMissTokens: 0
      }
    };
  }

  function emptyUsageStats() {
    return {
      version: 1,
      totalCostCny: 0,
      totalRequests: 0,
      pricedRequests: 0,
      unpricedRequests: 0,
      totalPromptTokens: 0,
      totalCompletionTokens: 0,
      totalCacheHitTokens: 0,
      totalCacheMissTokens: 0,
      last: null
    };
  }

  function toNonNegativeNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : 0;
  }

  /** 不修改传入对象，返回累加后的新统计对象。 */
  function applyUsageEvent(current, event) {
    const previous = current && typeof current === "object" ? current : {};
    const next = emptyUsageStats();
    next.totalCostCny = toNonNegativeNumber(previous.totalCostCny);
    next.totalRequests = toTokenCount(previous.totalRequests);
    next.pricedRequests = toTokenCount(previous.pricedRequests);
    next.unpricedRequests = toTokenCount(previous.unpricedRequests);
    next.totalPromptTokens = toTokenCount(previous.totalPromptTokens);
    next.totalCompletionTokens = toTokenCount(previous.totalCompletionTokens);
    next.totalCacheHitTokens = toTokenCount(previous.totalCacheHitTokens);
    next.totalCacheMissTokens = toTokenCount(previous.totalCacheMissTokens);
    next.last = previous.last || null;

    if (!event || typeof event !== "object") return next;
    next.totalRequests += 1;
    if (event.priced && Number.isFinite(Number(event.costCny))) {
      next.pricedRequests += 1;
      next.totalCostCny = roundCny(next.totalCostCny + Number(event.costCny));
    } else {
      next.unpricedRequests += 1;
    }
    const tokens = event.tokens || {};
    next.totalPromptTokens += toTokenCount(tokens.promptTokens);
    next.totalCompletionTokens += toTokenCount(tokens.completionTokens);
    next.totalCacheHitTokens += toTokenCount(tokens.cacheHitTokens);
    next.totalCacheMissTokens += toTokenCount(tokens.cacheMissTokens);
    next.last = event;
    return next;
  }

  function formatCny(amount, digits = 4) {
    const precision = Math.max(0, Math.min(8, Number(digits) || 0));
    if (!Number.isFinite(Number(amount)) || amount == null) return "—";
    const value = Number(amount);
    const threshold = 0.5 / Math.pow(10, precision);
    if (value > 0 && value < threshold) return `< ¥${threshold.toFixed(precision)}`;
    if (value === 0) return `¥${(0).toFixed(precision)}`;
    return `¥${value.toFixed(precision)}`;
  }

  function unpricedReasonText(reason) {
    return UNPRICED_REASON_LABELS[reason] || "暂无法估算";
  }

  return {
    PRICING_URL,
    PRICING_CHECKED_ON,
    MODEL_PRICES,
    MODEL_ALIASES,
    LEGACY_MODEL_MIGRATIONS,
    normalizeModel,
    isOfficialDeepSeekBase,
    migrateLegacyModel,
    isPeakTime,
    extractUsage,
    calculateUsageEvent,
    emptyUsageStats,
    applyUsageEvent,
    formatCny,
    unpricedReasonText
  };
});
