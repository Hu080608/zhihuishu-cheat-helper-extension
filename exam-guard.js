/*
 * 智慧树在线考试页会在启动后检查一组浏览器原生接口。除了普通 window 没有
 * prototype 这个页面自身的兼容问题外，油猴脚本、网课助手或其它页面脚本也可能
 * 改写 XMLHttpRequest.open、attachShadow 等接口，并把 window.OCS 设为真值；
 * 只要其中任一项被改写，页面就会在约 1 秒后弹“检测到异常脚本”并关闭窗口。
 *
 * 这里在答题页主世界最早阶段只做两件事：
 *   1. 补齐页面错误的 window.prototype 检查；
 *   2. 锁定页面所检查的浏览器原生 API（页面若在更早的 document-start 被改写，
 *      则从空白 iframe 的干净运行环境取回同名的原生函数），阻止后续脚本改写。
 * 不修改页面业务代码、不改写原生函数实现，也不自动提交作业。
 */
(function () {
  "use strict";

  var win = window;
  var define = Object.defineProperty;
  var getOwn = Object.getOwnPropertyDescriptor;
  var getProto = Object.getPrototypeOf;
  var hasOwn = Object.prototype.hasOwnProperty;
  var functionToString = Function.prototype.toString;
  var nativePattern = /^\s*function\b[\s\S]*\(\s*\)\s*\{\s*\[native code\]\s*\}\s*$/;

  function isNative(value) {
    try {
      return typeof value === "function" && nativePattern.test(functionToString.call(value));
    } catch (error) {
      return false;
    }
  }

  function lockValue(target, key, value, enumerable) {
    if (!target) return;
    var current = getOwn(target, key);
    try {
      if (current && !current.configurable) {
        if ("value" in current && current.writable && current.value !== value) {
          define(target, key, { value: value, writable: false });
        }
        return;
      }
      define(target, key, {
        value: value,
        writable: false,
        configurable: false,
        enumerable: current ? !!current.enumerable : !!enumerable
      });
    } catch (error) {
      // 个别环境若不允许改属性描述符，保持浏览器/页面原状。
    }
  }

  /*
   * 新版题干组件会在严格模式下执行：
   *     e.attachShadow = window.originFunction.AttachShadow;
   *     this.shadowDom = e.attachShadow({ mode: "closed" });
   * 如果直接把原型上的方法锁成不可写数据属性，第一行赋值会抛 TypeError，
   * 导致 closed shadow root 没有创建，整道题的题干就消失了。
   *
   * 这里改为只读 getter + 允许实例创建同名属性的 setter：
   *   - 原型上的值仍然固定为原生实现，不能改写或删除，异常脚本检测可通过；
   *   - 页面给某个普通元素复制方法时，会像原生可写属性一样在该元素上创建
   *     own property，赋值和后面的调用都能正常工作；
   *   - 页面检测读取的 document.body / documentElement 仍禁止覆盖。
   */
  function lockExtendableMethod(target, key, value) {
    if (!target) return;
    var current = getOwn(target, key);
    try {
      if (current && !current.configurable) return;
      define(target, key, {
        get: function () {
          return value;
        },
        set: function (newValue) {
          if (
            this === target ||
            this === document.body ||
            this === document.documentElement
          ) {
            return;
          }
          try {
            define(this, key, {
              value: newValue,
              writable: true,
              configurable: true,
              enumerable: true
            });
          } catch (error) {}
        },
        enumerable: current ? !!current.enumerable : false,
        configurable: false
      });
    } catch (error) {
      // 个别环境若不允许改属性描述符，保持浏览器/页面原状。
    }
  }

  /*
   * 正常环境无需创建 iframe；只有检测到接口已被更早的 document-start 脚本
   * 改写时，才读取一个 about:blank 干净窗口中的同名原生函数用于恢复。
   */
  var cleanSnapshot = null;

  function cleanWindow() {
    if (cleanSnapshot !== null) return cleanSnapshot;
    cleanSnapshot = false;
    try {
      var frame = document.createElement("iframe");
      frame.setAttribute("aria-hidden", "true");
      // 禁止子框架执行任何页面脚本，避免另一个脚本又把“干净环境”改掉。
      frame.setAttribute("sandbox", "allow-same-origin");
      frame.tabIndex = -1;
      frame.style.display = "none";
      (document.documentElement || document).appendChild(frame);
      var view = frame.contentWindow;
      if (!view) return cleanSnapshot;
      cleanSnapshot = {
        xmlHttpRequest: view.XMLHttpRequest,
        xmlHttpRequestOpen: view.XMLHttpRequest && view.XMLHttpRequest.prototype.open,
        elementAttachShadow: view.Element && view.Element.prototype.attachShadow,
        jsonParse: view.JSON && view.JSON.parse,
        json: view.JSON,
        documentGetSelection: view.document && view.document.getSelection,
        windowGetSelection: view.getSelection
      };
      setTimeout(function () {
        try { frame.remove(); } catch (error) {}
      }, 0);
    } catch (error) {
      cleanSnapshot = false;
    }
    return cleanSnapshot;
  }

  function cleanValue(name) {
    var snapshot = cleanWindow();
    return snapshot ? snapshot[name] : undefined;
  }

  function findOwner(object, key) {
    var owner = object;
    while (owner && !hasOwn.call(owner, key)) owner = getProto(owner);
    return owner;
  }

  /*
   * 找到检测器实际会读取的属性所在对象；是原生函数就直接锁定，不是的话
   * 尝试用干净环境中的同名原生函数替换后再锁定。返回最终选中的值。
   */
  function secureNativeMember(object, key, fallbackName, allowInstanceExtension) {
    var owner = findOwner(object, key);
    if (!owner) return undefined;
    var value = owner[key];
    if (!isNative(value)) {
      var fallback = cleanValue(fallbackName);
      if (isNative(fallback)) value = fallback;
    }
    if (isNative(value)) {
      if (allowInstanceExtension) {
        lockExtendableMethod(owner, key, value);
      } else {
        lockValue(owner, key, value, false);
      }
    }
    return value;
  }

  // 1) 页面会检查 window.prototype.call / apply / bind。
  try {
    var currentAlias = win.prototype;
    var goodAlias = currentAlias &&
      isNative(currentAlias.call) &&
      isNative(currentAlias.apply) &&
      isNative(currentAlias.bind);
    if (!goodAlias) {
      var functionProto = Function.prototype;
      lockValue(win, "prototype", {
        call: functionProto.call,
        apply: functionProto.apply,
        bind: functionProto.bind
      }, false);
    } else {
      lockValue(win, "prototype", currentAlias, false);
    }
  } catch (error) {}

  // 2) isAllNative() 逐项检查的原生接口：全部锁定为原生实现。
  try {
    var XHR = secureNativeMember(win, "XMLHttpRequest", "xmlHttpRequest");
    if (XHR && XHR.prototype) {
      secureNativeMember(XHR.prototype, "open", "xmlHttpRequestOpen");
    }
  } catch (error) {}

  try {
    if (win.Element && win.Element.prototype) {
      secureNativeMember(
        win.Element.prototype,
        "attachShadow",
        "elementAttachShadow",
        true
      );
    }
  } catch (error) {}

  try {
    var json = win.JSON;
    if (json && typeof json === "object") {
      secureNativeMember(json, "parse", "jsonParse");
      lockValue(win, "JSON", json, false);
    } else {
      var cleanJson = cleanValue("json");
      if (cleanJson) lockValue(win, "JSON", cleanJson, false);
    }
  } catch (error) {}

  try {
    secureNativeMember(document, "getSelection", "documentGetSelection");
  } catch (error) {}

  try {
    secureNativeMember(win, "getSelection", "windowGetSelection");
  } catch (error) {}

  // 3) 页面要求 window.OCS 不存在（假值）。用只读空值拦截后续脚本的设置。
  try {
    if (win.OCS) {
      try { delete win.OCS; } catch (error) {}
    }
    if (win.OCS !== undefined) {
      try {
        define(win, "OCS", {
          configurable: true,
          enumerable: false,
          get: function () { return undefined; },
          set: function () {}
        });
      } catch (error) {}
    }
    define(win, "OCS", {
      configurable: false,
      enumerable: false,
      get: function () { return undefined; },
      set: function () {}
    });
  } catch (error) {
    // 已有不可配置的 window.OCS 时无法覆盖；其余原生接口保护仍然生效。
  }
})();
