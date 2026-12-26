/**
 * 智慧树答题页内容脚本。
 *
 * 功能：
 * 1. 从当前题目 DOM 中提取题干、题型、选项；
 * 2. 通过后台 Service Worker 调用 DeepSeek；
 * 3. 自动点击选项 / 填写输入框；
 * 4. 自动切到下一题（不会自动点击“提交作业”）。
 */

(() => {
  if (window.__ZHS_DEEPSEEK_HELPER_LOADED__) return;
  window.__ZHS_DEEPSEEK_HELPER_LOADED__ = true;

  const QUESTION_TYPES = [
    "组合题",
    "听力题",
    "单选题",
    "多选题",
    "不定项选择题",
    "判断题",
    "填空客观题",
    "填空主观题",
    "填空题",
    "完形填空",
    "简答题",
    "论述题",
    "名词解释",
    "计算题",
    "材料题"
  ];

  const CHOICE_TYPES = [
    "单选题",
    "多选题",
    "不定项选择题",
    "判断题"
  ];

  let autoRunning = false;
  let stopRequested = false;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function cleanText(value) {
    return String(value || "")
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function normalizeForCompare(value) {
    return cleanText(value)
      .toLowerCase()
      .replace(/[\s。，,、；;：:！!？?（）()"'“”‘’]/g, "");
  }

  function isVisible(element) {
    if (!element || !element.isConnected) return false;
    const style = window.getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden") return false;
    return element.getClientRects().length > 0;
  }

  function getQuestionArea() {
    // 兼容旧版答题页：直接使用题目容器。
    const legacy = document.querySelector(".question-area-content");
    if (legacy && isVisible(legacy)) return legacy;

    // 新版考试页会用 v-show 把全部题目都渲染在 DOM 中，只显示当前题。
    // 必须选可见的叶子题目块，不能取到隐藏题目，也不能包含选项区。
    const examBlocks = Array.from(
      document.querySelectorAll(".examPaper_subject")
    ).filter(isVisible);
    if (examBlocks.length) {
      const leaves = examBlocks.filter(
        (block) =>
          !examBlocks.some(
            (other) => other !== block && block.contains(other)
          )
      );
      return leaves[0] || examBlocks[0];
    }

    // 其他兼容布局（例如听力页）：只在可见时使用 main，避免回到 body
    // 把隐藏题、答题卡和按钮文字一起带进题干。
    const main = document.querySelector("main");
    if (main && isVisible(main)) return main;
    return document.body;
  }

  function findLeafWithLetter(root) {
    const candidates = root.querySelectorAll("div, span, i, em, b, strong");
    for (const element of candidates) {
      if (element.children.length > 0) continue;
      const text = cleanText(element.innerText || element.textContent);
      if (/^[A-Z]$/i.test(text)) return text.toUpperCase();
    }
    return "";
  }

  function getOptionData(element) {
    const input = element.querySelector?.(
      'input[type="radio"], input[type="checkbox"]'
    );
    let letter = "";

    if (input && /^[A-Z]$/i.test(String(input.value || ""))) {
      letter = String(input.value).toUpperCase();
    }

    // 新版考试页的选项字母在 .label .mr10 中显示为 "A."，隐藏 input
    // 的 value 是选项 ID（数字），不能作为字母。先读显示字母。
    if (!letter) {
      const labelNode = element.querySelector(
        ".label .mr10, .label .ABCase, .mr10.ABCase"
      );
      const labelText = cleanText(labelNode?.innerText || labelNode?.textContent);
      const labelMatch = labelText.match(/^([A-Z])(?=[.、:：)）\s]|$)/i);
      if (labelMatch) letter = labelMatch[1].toUpperCase();
    }

    if (!letter) {
      letter = findLeafWithLetter(element);
    }

    const fullText = cleanText(element.innerText || element.textContent);
    if (!letter) {
      const match = fullText.match(/^([A-Z])(?:\s*[.、:：)）]|\s)/i);
      if (match) letter = match[1].toUpperCase();
    }

    let optionText = fullText;
    if (letter) {
      optionText = cleanText(
        fullText.replace(
          new RegExp(`^${letter}\\s*[.、:：)）]?\\s*`, "i"),
          ""
        )
      );
    }

    return {
      letter,
      text: optionText || fullText,
      element,
      input
    };
  }

  function getOptionElements(area) {
    // 新版考试页的选项是 .nodeLab（内部有隐藏 radio/checkbox）；
    // 旧版答题页则仍使用 label。优先当前题型真正使用的结构。
    let elements = Array.from(
      area.querySelectorAll(".subject_node .nodeLab")
    ).filter(isVisible);

    if (!elements.some((element) => getOptionData(element).letter)) {
      elements = Array.from(area.querySelectorAll("label")).filter(isVisible);
    }

    if (!elements.some((element) => getOptionData(element).letter)) {
      elements = Array.from(
        area.querySelectorAll('[role="radio"], [role="checkbox"]')
      ).filter(isVisible);
    }

    return elements
      .map(getOptionData)
      .filter((option) => option.letter && option.text);
  }

  function looksLikeQuestionHeader(text) {
    const value = cleanText(text);
    if (!value) return true;
    if (/^[一二三四五六七八九十百]+、/.test(value)) return true;
    if (QUESTION_TYPES.some((type) => value === type)) return true;
    if (/^（?\d+(?:\.\d+)?分）?$/.test(value)) return true;
    if (/^\d+、?$/.test(value)) return true;
    return false;
  }

  function getStemFromOptions(area, options) {
    if (!options.length) return "";

    const candidates = [];
    let node = options[0].element.parentElement;
    while (node && node !== area) {
      let previous = node.previousElementSibling;
      while (previous) {
        const text = cleanText(previous.innerText || previous.textContent);
        if (text && !looksLikeQuestionHeader(text) && text.length >= 6) {
          candidates.push(text);
        }
        previous = previous.previousElementSibling;
      }
      node = node.parentElement;
    }

    // 优先使用距离选项最近的一段题干。组合题/听力题上方可能有很长的
    // Directions、公共说明或音频播放器，不能按长度取。
    return candidates[0] || "";
  }

  function getGroupContext(area, options) {
    // 新版考试页每题是独立 .examPaper_subject。上面的 .subject_stem
    // 只是题号、题型和分值，不是组合题材料，跳过旧的上下文推断。
    if (area.matches?.(".examPaper_subject")) return "";
    if (!options.length) return "";

    // 找到当前小题所在的顶层题目块（通常是 question-area-content 下的 .flex-1）。
    let block = options[0].element.parentElement;
    while (block && block.parentElement && block.parentElement !== area) {
      block = block.parentElement;
    }
    if (!block) return "";

    const parts = [];
    let previous = block.previousElementSibling;
    while (previous) {
      const text = cleanText(previous.innerText || previous.textContent);
      if (
        text &&
        !looksLikeQuestionHeader(text) &&
        !looksLikeQuestionHeader(text.split(/\n/)[0] || "")
      ) {
        parts.unshift(text);
      }
      previous = previous.previousElementSibling;
    }
    return cleanText(parts.join("\n"));
  }

  function getAudioUrls(area) {
    const urls = new Set();
    const addUrl = (value) => {
      if (!value) return;
      try {
        const url = new URL(String(value), location.href).href;
        if (/^https?:/i.test(url) && /\.(?:mp3|m4a|wav|aac|ogg)(?:[?#]|$)/i.test(url)) {
          urls.add(url);
        }
      } catch (_) {
        // 忽略无效的音频地址
      }
    };

    area.querySelectorAll("audio, audio source").forEach((element) => {
      addUrl(element.currentSrc || element.getAttribute("src") || element.src);
    });
    area.querySelectorAll("[data-src], [data-audio-url], [data-url]").forEach((element) => {
      addUrl(
        element.getAttribute("data-src") ||
          element.getAttribute("data-audio-url") ||
          element.getAttribute("data-url")
      );
    });
    return Array.from(urls);
  }

  function getStemFromInputs(area) {
    const inputs = getAnswerInputs(area);
    if (!inputs.length) return "";

    const candidates = [];
    const firstLabel = inputs[0].closest("label");
    let node = firstLabel?.parentElement || inputs[0].parentElement;

    while (node && node !== area) {
      let previous = node.previousElementSibling;
      while (previous) {
        const text = cleanText(previous.innerText || previous.textContent);
        if (text && !looksLikeQuestionHeader(text) && text.length >= 6) {
          candidates.push(text);
        }
        previous = previous.previousElementSibling;
      }
      node = node.parentElement;
    }

    candidates.sort((a, b) => b.length - a.length);
    return candidates[0] || "";
  }

  function getReadableText(root) {
    const ignoredTags = new Set([
      "SCRIPT",
      "STYLE",
      "LABEL",
      "BUTTON",
      "INPUT",
      "TEXTAREA",
      "SELECT",
      "OPTION",
      "SVG",
      "IMG"
    ]);
    const blockTags = new Set([
      "ADDRESS",
      "ARTICLE",
      "ASIDE",
      "BLOCKQUOTE",
      "DIV",
      "DL",
      "DT",
      "DD",
      "FIELDSET",
      "FIGCAPTION",
      "FIGURE",
      "FOOTER",
      "FORM",
      "H1",
      "H2",
      "H3",
      "H4",
      "H5",
      "H6",
      "HEADER",
      "HR",
      "LI",
      "MAIN",
      "NAV",
      "OL",
      "P",
      "PRE",
      "SECTION",
      "TABLE",
      "TBODY",
      "TD",
      "TFOOT",
      "TH",
      "THEAD",
      "TR",
      "UL"
    ]);

    let result = "";
    const walk = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        result += node.nodeValue || "";
        return;
      }
      // ShadowRoot 是 DOCUMENT_FRAGMENT_NODE，没有 tagName；允许它进入
      // 后继续遍历 childNodes，才能读取 closed shadow root 中的题干。
      if (
        node.nodeType !== Node.ELEMENT_NODE &&
        node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE
      ) {
        return;
      }

      const tag = String(node.tagName || "").toUpperCase();
      if (ignoredTags.has(tag)) return;
      if (tag === "BR") {
        result += "\n";
        return;
      }

      const isBlock = blockTags.has(tag);
      if (isBlock) result += "\n";
      for (const child of node.childNodes) walk(child);
      if (isBlock) result += "\n";
    };

    walk(root);
    return result
      .replace(/\r/g, "")
      .replace(/[ \t]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function getClosedShadowRoot(element) {
    if (!element) return null;
    try {
      if (
        typeof chrome !== "undefined" &&
        chrome.dom &&
        typeof chrome.dom.openOrClosedShadowRoot === "function"
      ) {
        const root = chrome.dom.openOrClosedShadowRoot(element);
        if (root) return root;
      }
    } catch (_) {
      // 不是 shadow host 时 chrome.dom 会抛错，继续尝试其他节点。
    }
    return element.openOrClosedShadowRoot || element.shadowRoot || null;
  }

  function getStemFromShadow(area) {
    // 新版考试页用 QuestionStem 组件，以 closed shadow root 渲染题干。
    // 题目文字（含 .subject_describe 内部）在 light DOM 中取不到，
    // 但扩展内容脚本可用 chrome.dom.openOrClosedShadowRoot 读取。
    const containers = Array.from(area.querySelectorAll(".subject_describe"));
    for (const container of containers) {
      if (!isVisible(container)) continue;

      const nodes = [container, ...container.querySelectorAll("*")];
      for (const node of nodes) {
        const root = getClosedShadowRoot(node);
        if (!root) continue;
        const text = cleanText(getReadableText(root));
        if (text) return text;
      }

      // 有些题目以 Markdown 渲染，不创建 shadow root，文本直接在
      // .subject_describe 的 light DOM 中。
      const lightText = cleanText(getReadableText(container));
      if (lightText) return lightText;
    }
    return "";
  }

  function getFallbackStem(area) {
    const lines = getReadableText(area)
      .split(/\n+/)
      .map(cleanText)
      .filter(Boolean)
      .filter((line) => !looksLikeQuestionHeader(line));

    // 去掉“1、单选题（5分）”这类组合行里的题型标记
    const cleaned = lines.map((line) =>
      line
        .replace(/^[一二三四五六七八九十百]+、\s*/, "")
        .replace(/^\d+\s*、\s*/, "")
        .replace(
          /^(组合题|听力题|单选题|多选题|不定项选择题|判断题|填空客观题|填空主观题|填空题|完形填空|简答题|论述题|名词解释|计算题|材料题)\s*/,
          ""
        )
        .replace(/^（自动批阅）\s*/, "")
        .replace(/^（?\d+(?:\.\d+)?分）?\s*$/, "")
        .trim()
    );

    return cleanText(cleaned.filter(Boolean).join("\n"));
  }

  function extractQuestion() {
    const area = getQuestionArea();
    if (!area || !isVisible(area)) {
      throw new Error("未找到答题区域，请确认当前处于答题页面。");
    }

    const areaText = cleanText(area.innerText || area.textContent);
    const options = getOptionElements(area);

    const isExamPaper = Boolean(area.matches?.(".examPaper_subject"));
    let questionText = getStemFromShadow(area);
    if (!questionText && !isExamPaper) {
      questionText = getStemFromOptions(area, options);
      if (!questionText) questionText = getStemFromInputs(area);
      if (!questionText) questionText = getFallbackStem(area);
    }
    if (!questionText) {
      throw new Error("未能读取题目题干，可能遇到了尚未适配的新题型。");
    }

    const matchedTypes = QUESTION_TYPES.filter((item) => areaText.includes(item));
    let type = matchedTypes[0] || (options.length ? "选择题" : "主观题");
    const choiceType = matchedTypes.find((item) => CHOICE_TYPES.includes(item));
    const containerType = matchedTypes.find(
      (item) => item === "组合题" || item === "听力题"
    );
    if (containerType && choiceType) {
      type = `${containerType}（${choiceType}）`;
    }

    let number = "";
    const numberNode = area.querySelector(".subject_num");
    if (numberNode) {
      const numberMatch = cleanText(
        numberNode.innerText || numberNode.textContent
      ).match(/\d+(?:\.\d+)*/);
      if (numberMatch) number = numberMatch[0];
    }
    if (!number) {
      const numberMatch = areaText.match(
        /(?:^|\n)\s*(\d+(?:\.\d+)*)\s*[、．]\s*/
      );
      number = numberMatch ? numberMatch[1] : "";
    }
    const blankCount = getAnswerInputs(area).length;
    const context = getGroupContext(area, options);
    const audioUrls = getAudioUrls(area);
    const audioUrl = audioUrls[0] || "";

    const signature = [
      number,
      questionText,
      options.map((option) => `${option.letter}:${option.text}`).join("|"),
      blankCount,
      audioUrl
    ].join("##");

    return {
      area,
      number,
      type,
      question: questionText,
      context,
      options: options.map((option) => ({
        letter: option.letter,
        text: option.text
      })),
      optionElements: options,
      blankCount,
      audioUrl,
      audioUrls,
      signature
    };
  }

  function findVisibleButton(text) {
    return Array.from(document.querySelectorAll("button")).find(
      (button) => cleanText(button.innerText || button.textContent) === text && isVisible(button)
    );
  }

  function getNextButton() {
    return (
      findVisibleButton("下一题") ||
      findVisibleButton("下一道") ||
      findVisibleButton("下一题 >") ||
      findVisibleButton("Next")
    );
  }

  function isOptionSelected(option) {
    const element = option.element;
    if (!element) return false;

    // 新版单选、多选、判断题均用 Vue 给 .mr10 / .node_detail 加
    // onChecked 来表示选中；必须优先于隐藏 input.checked，否则会重复
    // 点击导致单选被取消、多选被切回。
    if (
      element.querySelector?.(".mr10.onChecked, .node_detail.onChecked")
    ) {
      return true;
    }

    if (option.input) return Boolean(option.input.checked);

    const letterElement = Array.from(element.querySelectorAll("div, span")).find(
      (child) => {
        if (child.children.length > 0) return false;
        return cleanText(child.innerText || child.textContent).toUpperCase() === option.letter;
      }
    );

    const className = String(letterElement?.className || "");
    if (/\bbg-mainBg\b/.test(className)) return true;
    if (element.className && /\bselected\b|\bactive\b|\bchecked\b/i.test(String(element.className))) {
      return true;
    }
    return false;
  }

  async function clickOption(option) {
    if (isOptionSelected(option)) return false;

    const element = option.element;
    element.scrollIntoView({ block: "center", behavior: "smooth" });
    await sleep(100);

    // 新版 .nodeLab 的 Vue click 监听器就在外层 div 上，而且它的隐藏
    // input 不是 label 关联控件；直接点击 input 不会稳定触发选中。
    // 旧版 label 仍保留 label / input 的原有操作方式。
    const isExamNode = Boolean(element.matches?.(".nodeLab"));
    const target = isExamNode ? element : option.input || element;
    target.click();

    await sleep(180);

    if (!isExamNode && !isOptionSelected(option)) {
      element.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          view: window
        })
      );
      await sleep(120);
    }

    return true;
  }

  function setNativeInputValue(element, value) {
    const prototype =
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");

    if (descriptor && descriptor.set) {
      descriptor.set.call(element, value);
    } else {
      element.value = value;
    }

    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    element.dispatchEvent(new Event("blur", { bubbles: true }));
  }

  function setContentEditableValue(element, value) {
    element.focus();
    element.textContent = value;
    element.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        inputType: "insertText",
        data: value
      })
    );
    element.dispatchEvent(new Event("change", { bubbles: true }));
    element.blur();
  }

  function getAnswerInputs(area) {
    return Array.from(
      area.querySelectorAll(
        'textarea, input[type="text"], input:not([type]), [contenteditable="true"]'
      )
    ).filter((element) => {
      if (!isVisible(element)) return false;
      if (element.disabled || element.readOnly) return false;
      if (
        element instanceof HTMLInputElement &&
        ["radio", "checkbox", "hidden", "button", "submit", "reset", "file"].includes(
          element.type
        )
      ) {
        return false;
      }
      return true;
    });
  }

  function parseModelOutput(rawContent) {
    let text = String(rawContent || "").trim();
    text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();

    const candidates = [text];
    const firstBrace = text.indexOf("{");
    const lastBrace = text.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      candidates.push(text.slice(firstBrace, lastBrace + 1));
    }

    for (const candidate of candidates) {
      try {
        const parsed = JSON.parse(candidate);
        if (parsed && typeof parsed === "object") return parsed;
      } catch (_) {
        // 继续尝试下一个候选
      }
    }

    return { answer: text };
  }

  function answerValueOf(data) {
    const value =
      data?.answer ??
      data?.answers ??
      data?.result ??
      data?.option ??
      data?.answerLetter ??
      data?.content ??
      "";

    if (Array.isArray(value)) return value.join("");
    if (value && typeof value === "object") {
      return Object.values(value).join(" ");
    }
    return String(value || "").trim();
  }

  function resolveOptionIndices(question, data) {
    const options = question.optionElements;
    if (!options.length) return [];

    const answerText = answerValueOf(data);
    if (!answerText) return [];

    // 1. 纯字母答案：A / A,C / AC / A、C
    const upper = answerText.toUpperCase().trim();
    if (/^[A-Z](?:\s*[,，、/;；]?\s*[A-Z])*$/.test(upper)) {
      const letters = upper.match(/[A-Z]/g) || [];
      const validLetters = new Set(options.map((option) => option.letter));
      if (letters.length && letters.every((letter) => validLetters.has(letter))) {
        return [...new Set(letters)]
          .map((letter) => options.findIndex((option) => option.letter === letter))
          .filter((index) => index >= 0);
      }
    }

    // 2. “答案：A”“正确答案是 AC”等格式
    const letterMatch = upper.match(/(?:答案|ANSWER)?\s*[:：]?\s*([A-Z](?:\s*[,，、/;；]?\s*[A-Z])*)/);
    if (letterMatch) {
      const letters = letterMatch[1].match(/[A-Z]/g) || [];
      const validLetters = new Set(options.map((option) => option.letter));
      if (letters.length && letters.every((letter) => validLetters.has(letter))) {
        return [...new Set(letters)]
          .map((letter) => options.findIndex((option) => option.letter === letter))
          .filter((index) => index >= 0);
      }
    }

    // 3. 按选项文本精确 / 包含匹配
    const normalizedAnswer = normalizeForCompare(answerText);
    if (normalizedAnswer) {
      const exact = options.findIndex(
        (option) => normalizeForCompare(option.text) === normalizedAnswer
      );
      if (exact >= 0) return [exact];

      const contained = options
        .map((option, index) => ({
          index,
          text: normalizeForCompare(option.text)
        }))
        .filter(
          ({ text }) =>
            text &&
            (text.includes(normalizedAnswer) || normalizedAnswer.includes(text))
        );

      if (contained.length === 1) return [contained[0].index];
    }

    return [];
  }

  function parseOrderedBlankPairs(text, expectedCount = 0) {
    const source = cleanText(text);
    if (!source) return [];

    const pairs = new Map();
    const pattern =
      /(?:^|[\s,，;；|｜])\s*\(?(\d{1,2})\)?\s*(?:[.、:：\-–—=)）]\s*|\s+)?([A-Z])(?=[\s,，;；|｜]|$)/gi;
    let match;
    while ((match = pattern.exec(source)) !== null) {
      pairs.set(Number(match[1]), match[2].toUpperCase());
    }

    if (!pairs.size) return [];

    const length = expectedCount || Math.max(...pairs.keys());
    return Array.from({ length }, (_, index) => pairs.get(index + 1) || "");
  }

  function splitBlankAnswerText(answer, expectedCount = 0) {
    const source = cleanText(answer)
      .replace(/^(?:答案|answer)\s*[:：]\s*/i, "")
      .trim();
    if (!source) return [];

    const ordered = parseOrderedBlankPairs(source, expectedCount);
    if (ordered.length) return ordered;

    if (/[|｜]/.test(source)) {
      return source
        .split(/\s*[|｜]\s*/)
        .map((item) => cleanText(item))
        .filter(Boolean);
    }

    if (expectedCount > 1) {
      const separated = source
        .split(/[\n,，;；、]+/)
        .map((item) => cleanText(item))
        .filter(Boolean);
      if (separated.length === expectedCount) return separated;

      // 选词填空常见返回：“N L I H F G E J M H”，每个空只有一个字母。
      const compactLetters = source.replace(/[\s,，;；、/|｜]+/g, "");
      if (
        /^[A-Z]+$/i.test(compactLetters) &&
        compactLetters.length === expectedCount
      ) {
        return compactLetters.split("");
      }

      const tokens = source.split(/\s+/).filter(Boolean);
      if (
        tokens.length === expectedCount &&
        tokens.every((token) => /^[A-Z]$/i.test(token))
      ) {
        return tokens.map((token) => token.toUpperCase());
      }
    }

    return [source];
  }

  function normalizeSingleBlank(value) {
    const text = cleanText(value);
    if (!text || /^\d+\.\d+$/.test(text)) return text;

    const prefixed = text.match(
      /^\(?\d{1,2}\)?\s*(?:[.、:：\-–—=)）])\s*(.+)$/
    );
    return prefixed ? cleanText(prefixed[1]) : text;
  }

  function getBlankAnswers(data, expectedCount = 0) {
    const possibleBlanks =
      data?.blanks ?? data?.answers ?? data?.fillAnswers ?? data?.answer;

    let blanks = [];
    if (Array.isArray(possibleBlanks)) {
      blanks = possibleBlanks.map(normalizeSingleBlank);
    } else if (possibleBlanks && typeof possibleBlanks === "object") {
      blanks = Object.keys(possibleBlanks)
        .sort((a, b) => Number(a) - Number(b))
        .map((key) => normalizeSingleBlank(possibleBlanks[key]));
    } else if (typeof possibleBlanks === "string") {
      blanks = splitBlankAnswerText(possibleBlanks, expectedCount);
    }

    if (!blanks.length) {
      const fallback = answerValueOf(data);
      if (fallback) blanks = splitBlankAnswerText(fallback, expectedCount);
    }

    if (blanks.length === 1 && expectedCount > 1) {
      const parsed = splitBlankAnswerText(blanks[0], expectedCount);
      if (parsed.length > 1) blanks = parsed;
    }

    return blanks.filter((item, index) => item || index < expectedCount);
  }

  async function applyAnswer(question, data) {
    if (question.optionElements.length > 0) {
      const indices = resolveOptionIndices(question, data);
      if (!indices.length) {
        throw new Error(`无法把模型答案“${answerValueOf(data)}”映射到选项。`);
      }

      for (const index of indices) {
        await clickOption(question.optionElements[index]);
      }
      await sleep(350);

      const letters = indices.map((index) => question.optionElements[index].letter);
      return `已选择 ${letters.join("")}`;
    }

    const inputs = getAnswerInputs(question.area);
    if (!inputs.length) {
      throw new Error("没有找到可填写的输入框。");
    }

    const blanks = getBlankAnswers(data, inputs.length);
    if (!blanks.length) {
      throw new Error("模型没有返回可填写的答案。");
    }

    if (inputs.length > 1 && blanks.length !== inputs.length) {
      throw new Error(
        `模型返回了 ${blanks.length} 个空答案，但页面有 ${inputs.length} 个空，已停止填写。`
      );
    }

    for (let index = 0; index < inputs.length; index += 1) {
      const value = blanks[index] ?? blanks[0] ?? "";
      const input = inputs[index];
      if (input.isContentEditable) {
        setContentEditableValue(input, value);
      } else {
        setNativeInputValue(input, value);
      }
      await sleep(100);
    }

    return inputs.length > 1 ? `已填写 ${inputs.length} 个空` : "已填写答案";
  }

  function requestAudioTranscript(audioUrl) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(
        { type: "DS_TRANSCRIBE", audioUrl },
        (result) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          if (!result) {
            reject(new Error("后台没有响应，请重新加载扩展后再试。"));
            return;
          }
          if (!result.ok) {
            reject(new Error(result.error || "听力音频转写失败。"));
            return;
          }
          resolve(result.data);
        }
      );
    });
  }

  async function askDeepSeek(question) {
    let transcript = "";
    if (/听力/.test(question.type || "")) {
      if (!question.audioUrl) {
        throw new Error("这是听力题，但当前题目区域没有找到音频地址。");
      }
      setStatus("正在识别听力音频，首次可能需要几分钟，请稍候…", "loading");
      const result = await requestAudioTranscript(question.audioUrl);
      transcript = result.text || "";
      setStatus(
        result.cached
          ? "已读取缓存的音频转写，正在请求 DeepSeek…"
          : result.engine === "local"
            ? "本地语音识别完成，正在请求 DeepSeek…"
            : "音频转写完成，正在请求 DeepSeek…",
        "loading"
      );
    }

    const payload = {
      number: question.number,
      type: question.type,
      question: question.question,
      context: question.context || "",
      options: question.options,
      blankCount: question.blankCount,
      transcript
    };

    const response = await new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: "DS_ASK", question: payload }, (result) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!result) {
          reject(new Error("后台没有响应，请重新加载扩展后再试。"));
          return;
        }
        if (!result.ok) {
          reject(new Error(result.error || "DeepSeek 请求失败。"));
          return;
        }
        resolve(result.data);
      });
    });

    return {
      raw: response.content,
      parsed: parseModelOutput(response.content)
    };
  }

  function waitForQuestionChange(previousSignature, timeout = 15000) {
    return new Promise((resolve) => {
      const startedAt = Date.now();
      const timer = setInterval(() => {
        let signature = "";
        try {
          signature = extractQuestion().signature;
        } catch (_) {
          // 页面切换时可能短暂取不到题目，继续等待
        }

        if (signature && signature !== previousSignature) {
          clearInterval(timer);
          setTimeout(() => resolve(true), 500);
          return;
        }

        if (Date.now() - startedAt > timeout) {
          clearInterval(timer);
          resolve(false);
        }
      }, 300);
    });
  }

  async function answerOneQuestion() {
    const question = extractQuestion();
    if (!question.question) {
      throw new Error("未能读取题干，请确认题目已加载完成。");
    }

    setStatus(`正在分析第 ${question.number || "?"} 题…`);
    const { parsed } = await askDeepSeek(question);
    const detail = await applyAnswer(question, parsed);
    return { question, detail };
  }

  async function runAuto() {
    if (autoRunning) return;
    autoRunning = true;
    stopRequested = false;
    updateButtons();

    let completed = 0;

    try {
      while (!stopRequested) {
        const { question, detail } = await answerOneQuestion();
        completed += 1;
        setStatus(
          `第 ${question.number || completed} 题完成：${detail}`,
          "success"
        );

        await sleep(900);
        if (stopRequested) break;

        const nextButton = getNextButton();
        if (!nextButton || nextButton.disabled) {
          setStatus(
            `已完成 ${completed} 题，已到最后一题。请核对答案后手动提交作业。`,
            "done"
          );
          break;
        }

        const previousSignature = question.signature;
        nextButton.click();

        const changed = await waitForQuestionChange(previousSignature, 15000);
        if (!changed) {
          throw new Error("点击“下一题”后没有检测到新题目，已停止。");
        }

        await sleep(500);
      }

      if (stopRequested) {
        setStatus("已停止自动答题。", "warn");
      }
    } catch (error) {
      console.error("[DeepSeek Helper]", error);
      setStatus(`已停止：${error.message}`, "error");
    } finally {
      autoRunning = false;
      stopRequested = false;
      updateButtons();
    }
  }

  async function answerCurrent() {
    if (autoRunning) return;
    autoRunning = true;
    stopRequested = false;
    updateButtons();

    try {
      const { question, detail } = await answerOneQuestion();
      setStatus(
        `第 ${question.number || "当前"} 题完成：${detail}`,
        "success"
      );
    } catch (error) {
      console.error("[DeepSeek Helper]", error);
      setStatus(`答题失败：${error.message}`, "error");
    } finally {
      autoRunning = false;
      updateButtons();
    }
  }

  // ---------------------------------------------------------------------------
  // 悬浮面板
  // ---------------------------------------------------------------------------

  const host = document.createElement("div");
  host.id = "zhs-deepseek-helper-host";
  host.style.display = "none";
  document.documentElement.appendChild(host);

  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; }
      .is-hidden { display: none !important; }
      .mini {
        position: fixed;
        right: 12px;
        bottom: 12px;
        z-index: 2147483647;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 30px;
        height: 30px;
        padding: 0;
        border: 0;
        border-radius: 999px;
        background: rgba(13, 13, 13, 0.82);
        box-shadow: 0 6px 18px rgba(15, 23, 42, 0.22);
        color: #fff;
        cursor: pointer;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
          "Microsoft YaHei", sans-serif;
        font-size: 13px;
        font-weight: 700;
        opacity: 0.72;
        transition: opacity 0.15s ease, transform 0.15s ease;
      }
      .mini:hover {
        opacity: 1;
        transform: scale(1.06);
      }
      .mini-dot {
        position: absolute;
        top: 4px;
        right: 4px;
        width: 6px;
        height: 6px;
        border-radius: 999px;
        background: #22c55e;
      }
      .panel {
        position: fixed;
        right: 12px;
        bottom: 12px;
        z-index: 2147483647;
        width: 236px;
        border: 1px solid rgba(15, 23, 42, 0.10);
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.98);
        box-shadow: 0 12px 36px rgba(15, 23, 42, 0.16);
        color: #0f172a;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
          "Microsoft YaHei", sans-serif;
        overflow: hidden;
        backdrop-filter: blur(10px);
      }
      .head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 9px 11px;
        background: #0d0d0d;
        color: #fff;
      }
      .brand {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        font-weight: 600;
      }
      .dot {
        width: 6px;
        height: 6px;
        border-radius: 999px;
        background: #22c55e;
        box-shadow: 0 0 0 2px rgba(34, 197, 94, 0.18);
      }
      .icon-button {
        width: 20px;
        height: 20px;
        border: 0;
        border-radius: 5px;
        color: #fff;
        background: transparent;
        cursor: pointer;
        font-size: 14px;
        line-height: 20px;
      }
      .icon-button:hover { background: rgba(255, 255, 255, 0.12); }
      .body { padding: 9px 10px 10px; }
      .body.hidden { display: none; }
      .status {
        min-height: 30px;
        margin-bottom: 7px;
        padding: 6px 8px;
        border-radius: 7px;
        background: #f1f5f9;
        color: #475569;
        font-size: 11px;
        line-height: 1.4;
        word-break: break-word;
      }
      .status.success { background: #ecfdf5; color: #047857; }
      .status.error { background: #fef2f2; color: #b91c1c; }
      .status.warn { background: #fffbeb; color: #b45309; }
      .status.done { background: #eef2ff; color: #3730a3; }
      .row { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 5px; }
      .button {
        height: 28px;
        border: 1px solid #e2e8f0;
        border-radius: 7px;
        background: #fff;
        color: #334155;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
      }
      .button:hover:not(:disabled) { background: #f8fafc; }
      .button.primary {
        border-color: #0d0d0d;
        background: #0d0d0d;
        color: #fff;
      }
      .button.primary:hover:not(:disabled) { background: #262626; }
      .button.danger { color: #b91c1c; border-color: #fecaca; }
      .button:disabled { opacity: 0.45; cursor: not-allowed; }
      .tip {
        margin-top: 7px;
        color: #94a3b8;
        font-size: 9px;
        line-height: 1.4;
      }
    </style>
    <button class="mini" id="mini" title="打开 DeepSeek 答题助手">
      D<span class="mini-dot"></span>
    </button>
    <div class="panel is-hidden" id="panel">
      <div class="head">
        <div class="brand"><span class="dot"></span> DeepSeek 答题助手</div>
        <button class="icon-button" id="toggle" title="收起为悬浮球">−</button>
      </div>
      <div class="body" id="body">
        <div class="status" id="status">待机中</div>
        <div class="row">
          <button class="button" id="answer-one">答当前题</button>
          <button class="button primary" id="auto">自动答题</button>
          <button class="button danger" id="stop" disabled>停止</button>
        </div>
        <div class="tip">AI 生成答案，请自行核对；不会自动提交。</div>
      </div>
    </div>
  `;

  const miniButton = shadow.getElementById("mini");
  const panelElement = shadow.getElementById("panel");
  const statusElement = shadow.getElementById("status");
  const toggleButton = shadow.getElementById("toggle");
  const bodyElement = shadow.getElementById("body");
  const answerOneButton = shadow.getElementById("answer-one");
  const autoButton = shadow.getElementById("auto");
  const stopButton = shadow.getElementById("stop");

  function setStatus(text, level = "") {
    statusElement.textContent = text;
    statusElement.className = `status ${level}`.trim();
    try {
      chrome.runtime.sendMessage({ type: "DS_STATUS", text, level });
    } catch (_) {
      // popup 未打开时忽略
    }
  }

  function updateButtons() {
    answerOneButton.disabled = autoRunning;
    autoButton.disabled = autoRunning;
    stopButton.disabled = !autoRunning;
  }

  function showMini() {
    panelElement.classList.add("is-hidden");
    miniButton.classList.remove("is-hidden");
  }

  function showPanel() {
    miniButton.classList.add("is-hidden");
    panelElement.classList.remove("is-hidden");
  }

  function applyFloatingPanelSetting(enabled) {
    const visible = Boolean(enabled);
    host.style.display = visible ? "" : "none";
    if (visible) showMini();
  }

  toggleButton.addEventListener("click", () => {
    showMini();
  });

  miniButton.addEventListener("click", () => {
    showPanel();
  });

  chrome.storage.local.get({ showFloatingPanel: false }, (config) => {
    applyFloatingPanelSetting(config.showFloatingPanel);
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && Object.prototype.hasOwnProperty.call(changes, "showFloatingPanel")) {
      applyFloatingPanelSetting(changes.showFloatingPanel.newValue);
    }
  });

  answerOneButton.addEventListener("click", () => {
    answerCurrent();
  });

  autoButton.addEventListener("click", () => {
    runAuto();
  });

  stopButton.addEventListener("click", () => {
    stopRequested = true;
    setStatus("正在停止，当前请求结束后会停下…", "warn");
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "DS_START_AUTO") {
      if (!autoRunning) runAuto();
      sendResponse({ ok: true });
      return false;
    }

    if (message?.type === "DS_ANSWER_CURRENT") {
      if (!autoRunning) answerCurrent();
      sendResponse({ ok: true });
      return false;
    }

    if (message?.type === "DS_STOP") {
      stopRequested = true;
      setStatus("正在停止，当前请求结束后会停下…", "warn");
      sendResponse({ ok: true });
      return false;
    }

    if (message?.type === "DS_STT_PROGRESS") {
      setStatus(message.text || "正在本地识别听力音频…", "loading");
      sendResponse({ ok: true });
      return false;
    }

    if (message?.type === "DS_GET_STATE") {
      sendResponse({
        ok: true,
        autoRunning,
        status: statusElement.textContent
      });
      return false;
    }

    return false;
  });

  setStatus("已就绪：点击“答当前题”或“自动答题”。");
  updateButtons();
})();
