# 智慧树 DeepSeek 答题助手

一个 Chrome / Edge Manifest V3 扩展：读取智慧树答题页当前题目，调用 DeepSeek
生成答案，并自动选择选项或填写输入框。听力题内置本地 Whisper 语音识别，
**无需再配置语音转写接口**；扩展弹窗还会显示 DeepSeek 的累计调用次数、
token 用量和估算花费。

> 仅用于个人学习与题目核对。请遵守学校/平台规定，不要用于违规考试或作业。
> 自动答题到最后一题会停止，不会自动提交作业。

## 版本 1.4.1：修复新版页面题干消失

- 修复在 1.2.2–1.4.0 中加载扩展后，智慧树新版考试/作业页的题干变为空白的问题。
  原因是防护脚本曾把 `Element.prototype.attachShadow` 锁成不可写的数据属性；新版
  题干组件会在严格模式下执行 `e.attachShadow = window.originFunction.AttachShadow`，
  于是抛出 `TypeError`，closed shadow root 没有创建，整道题干因此无法显示。
- 现在对 `attachShadow` 使用只读 getter 与允许普通元素创建同名属性的 setter：
  原型和 `document.body` 上的值仍固定为原生实现，异常脚本检测继续通过；页面给
  题干容器复制原生方法时也能像原生可写属性一样成功赋值。其余原生接口保护不变。
- 更新后请在扩展管理页点击“重新加载”，然后刷新答题页；如果使用压缩包，请将
  1.4.1 完整解压后重新加载/替换旧版本。

## 版本 1.4.0：花费统计与新模型

- 扩展弹窗顶部新增“DeepSeek 用量估算”卡片：显示累计估算花费、调用次数、
  输入 / 输出 tokens、缓存命中 / 未命中 tokens 和最近一次调用，支持手动刷新
  并会随新调用自动更新。统计只保存在本机浏览器存储中。
- 默认模型切换为 `deepseek-flash`，同时提供 `deepseek-v4-pro`。官方 API 地址
  会自动把旧配置 `deepseek-chat` / `deepseek-reasoner` 分别迁移为
  `deepseek-flash` / `deepseek-v4-pro`；官方请求会传入
  `thinking: {"type": "disabled"}` 关闭新模型默认的思考模式，以缩短答题等待
  时间并降低费用。自定义兼容网关仍可使用旧模型名，扩展不会向它发送
  `thinking` 参数。
- 花费按调用时间所在的官方价格档位估算：**人民币 / 百万 tokens**，以下为
  2026-12-26 核对的价格（如官方调整，请以
  [DeepSeek 官方价格页](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)
  为准）：

  | 模型 | 时段 | 缓存命中 | 缓存未命中 | 输出 |
  | --- | --- | ---: | ---: | ---: |
  | `deepseek-flash` | 高峰 | ¥0.04 | ¥2.00 | ¥8.00 |
  | `deepseek-flash` | 空闲 | ¥0.02 | ¥1.00 | ¥4.00 |
  | `deepseek-v4-pro` | 高峰 | ¥0.30 | ¥9.00 | ¥27.00 |
  | `deepseek-v4-pro` | 空闲 | ¥0.15 | ¥4.50 | ¥13.50 |

  高峰时段为北京时间周一至周五 09:00–12:00、14:00–18:00；其余时段及周末
  为空闲时段。当前估算未排除中国法定节假日，节假日会按工作日时段计算，
  因此只是估算值，**最终以 DeepSeek 开放平台账单为准**。
- 只有成功返回并完成计费记录的 DeepSeek 对话请求才计入调用次数：答案请求、
  自动答题请求和“测试连接”都计入，失败的请求不计入；JSON 模式不支持时的
  自动重试只计最终成功的一次。自定义语音转写与本地 Whisper 识别不计入。
  自定义 API 地址、未知模型或响应缺少 `usage` 时，只累计调用次数和可获得的
  token 数，不计金额，并在卡片中标注未计价次数。
- 新增 `billing.js` 负责单价表、模型迁移与费用计算；`background.js` 在每次
  成功响应后更新用量，`popup.html` / `popup.css` / `popup.js` 显示统计。
  从 1.3.0 升级后请在扩展管理页点击“重新加载”。

## 版本 1.3.0：适配新版考试/作业页

- 新增对智慧树新版答题页的支持：新版页面会把整套题目的
  `.examPaper_subject` 同时渲染在 DOM 中，仅显示当前一题；题干则通过
  closed shadow root 渲染。本版会自动定位当前可见的题目块，并使用
  `chrome.dom.openOrClosedShadowRoot` 读取题干，不再把隐藏题目、
  答题卡或按钮文字当成题目内容。
- 新版选项使用 `.subject_node .nodeLab` 结构，隐藏的 `input` 值不再是
  选项字母。本版会读取页面显示的 A/B/C/D 字母和选项正文，支持单选、
  多选、判断题；多选逐项选中，并按 Vue 的 `onChecked` 状态判断是否
  已选，避免单选被再次点击取消、多选被切回。
- 旧版答题页的原生检测、本地 Whisper 听力识别、填空客观题和组合题
  处理保留不变。
- 更新后请在 `edge://extensions/` 或 `chrome://extensions/` 中点击扩展
  卡片上的“重新加载”，然后刷新新版答题页。

## 版本 1.2.2：进一步修复“检测到异常脚本”误报

- 智慧树旧版在线答题页的原生检测会检查 `window.prototype.call`、
  `window.prototype.apply`、`window.prototype.bind`，以及
  `XMLHttpRequest.prototype.open`、`JSON.parse`、`window.getSelection`、
  `document.getSelection`、`document.body.attachShadow` 是否为原生函数，
  并要求 `window.OCS` 为假值。
- 1.2.1 只补齐了缺失的 `window.prototype`。1.2.2 在答题页最早阶段同时锁定
  上述页面检查的原生接口，并把 `window.OCS` 保持为 `undefined`，阻止后续脚本
  改写这些接口。如果检测到接口已被更早的脚本改写，会从禁用页面脚本的隐藏
  `iframe` 中取回同名原生函数。扩展不改写业务代码，也不修改题目、答案或计时器。
- 更新后请在 `chrome://extensions/` 或 `edge://extensions/` 中点击扩展卡片上的
  “重新加载”，然后**刷新答题页**（建议 `Ctrl+Shift+R` 硬刷新）。
- 1.2.2 会阻止其他脚本在答题页篡改这些底层接口，因此依赖同类 hook 的网课助手、
  改请求脚本或读取 closed shadow root 的脚本可能失效。如果仍出现提示，请先
  暂时关闭其他扩展/油猴脚本和答题类扩展后重试；也可以使用全新浏览器用户配置。
  这类提示并不保证只靠扩展就能绕过所有检测。

## 版本 1.2.0：免配置听力识别

- 只需要填写 **DeepSeek API Key**；不再要求语音转写账号或 Key。
- 听力音频在浏览器本机解码，并由随扩展打包的 Whisper `tiny.en`
  （ONNX 量化版）转成文字；音频不会上传到第三方语音服务。
- 转写出的文字和当前题目会发送给 DeepSeek 用于作答。
- 首次识别通常需要数秒；一台测试机处理约 24 分钟听力音频耗时约 2 分 12 秒。
  识别期间请保持答题页打开，不要关闭浏览器。
- 转写结果保存在本机浏览器存储中（最多保留最近 8 段音频），同一音频再次作答
  会直接复用。

本地模型是英语专用版，适合英语听力题；非英语听力或对准确率有更高要求时，
可以改用下面的远程转写方式。

## 安装

1. 使用较新的桌面版 Chrome 或 Edge，打开 `chrome://extensions/`
   （Edge 为 `edge://extensions/`）。
2. 打开“开发者模式”。
3. 点击“加载已解压的扩展程序”，选择本目录 `zhihuishu-deepseek-helper`。
   整个目录约 54 MB，`vendor` 文件夹不可删除；如果使用压缩包，请先完整解压。
4. 在扩展列表中找到“智慧树 DeepSeek 答题助手”，点击图标。
5. 填写 DeepSeek API Key，保持官方 API 地址与默认的 `deepseek-flash` 模型，
   点击“保存配置”。语音转写设置留空即可。

DeepSeek API Key 获取地址：<https://platform.deepseek.com/api_keys>

## 使用

1. 打开智慧树答题页并刷新一次。
2. 点击浏览器工具栏中的扩展图标。
3. 点击“测试连接”，确认 DeepSeek API Key 可用。
   这次测试调用也会计入弹窗顶部的花费估算。
4. 点击“答当前题”只回答当前题；点击“自动答题”会逐题作答并自动点击
   “下一题”。遇到听力题时，扩展会先转写音频再让 DeepSeek 作答。
5. 页面悬浮控件默认完全隐藏，所有操作都可以在扩展弹窗完成。
   如需页面内快捷控制，可在弹窗勾选“在答题页显示迷你悬浮球”；开启后右下角
   只显示一个 30px 小圆点，点击才展开紧凑面板。

## 花费估算常见问题

- **为什么测试成功但花费很小或显示未计价？** 测试只发送一条很短的消息，
  费用可能小于 `¥0.0001`，卡片会显示下限；如果 API 地址不是
  `https://api.deepseek.com`、模型不在内置价目表中，或接口没有返回
  `usage`，则只增加调用次数而不估算金额。
- **为什么总和可能与官方账单略有差异？** 估算使用响应中的
  `prompt_cache_hit_tokens`、`prompt_cache_miss_tokens`、`completion_tokens`
  与公开单价；实际扣费还受官方四舍五入、赠送额度、汇率、优惠活动和法定节假日
  等因素影响。本扩展不读取 DeepSeek 账户余额或官方账单。
- **统计会上传吗？如何清空？** 统计只保存在本机 `chrome.storage.local` 的
  `usageStats` 键中，不会上传到除 DeepSeek 请求之外的任何服务。卸载扩展或在
  浏览器扩展管理页清除该扩展的数据即可清空。

## 可选：接入远程语音转写

默认留空“语音转写接口地址”时使用本地 Whisper。若想使用云端服务，在扩展
弹窗的“听力题语音转写”中填写一个 OpenAI 兼容的 `/audio/transcriptions`
接口和对应的 Key。常见配置示例：

| 服务 | 语音转写接口地址 | 模型 |
| --- | --- | --- |
| OpenAI | `https://api.openai.com/v1/audio/transcriptions` | `whisper-1` |
| Groq | `https://api.groq.com/openai/v1/audio/transcriptions` | `whisper-large-v3-turbo` |
| SiliconFlow | `https://api.siliconflow.cn/v1/audio/transcriptions` | `FunAudioLLM/SenseVoiceSmall` |

接口地址也可以只填到 `/v1`，扩展会自动补上 `/audio/transcriptions`。
保存时浏览器会询问是否允许访问该接口域名，需要点击允许。语音转写 Key 与
DeepSeek API Key 分开填写，均只保存在本机。

远程模式下，扩展会下载音频并上传到所配置的接口。当前远程模式音频大小上限
为 24 MB；本地模式不使用这个远程大小限制，但会受浏览器内存和可用存储空间
影响。如果服务商限制文件大小或时长，转写可能失败，需要改用支持更大文件的
接口、恢复使用本地模式或手动提供转写文本。

## 文件说明

- `manifest.json`：扩展清单。
- `background.js`：调用 DeepSeek API、记录每次成功调用的用量、管理转写缓存与
  本地识别 offscreen 文档。
- `billing.js`：模型名称迁移、官方单价表、高峰 / 空闲时段判断与花费估算。
- `offscreen.html` / `offscreen.js`：在扩展的 offscreen 文档中运行本地
  Whisper 模型，不占用答题页主线程。
- `vendor/`：随扩展打包的 Transformers.js、ONNX Runtime Web 与
  `whisper-tiny.en` 量化模型（约 54 MB）。
- `exam-guard.js`：仅在智慧树 `onlineexamh5new` 答题页启动早期补齐
  `window.prototype`，并保护页面原生接口检测所用的 API 与 `window.OCS`，
  减少“检测到异常脚本”误报；对 `attachShadow` 的锁定兼容新版题干组件给
  元素实例复制原生方法的用法。
- `content.js`：读取题目、点击选项、填写答案、自动翻页。
- `popup.html` / `popup.css` / `popup.js`：扩展弹窗配置界面与花费统计卡片。
- `THIRD_PARTY_NOTICES.md`：第三方组件与许可说明。

## 已适配题型

- 单选题、多选题、判断题。
- 新版考试/作业页（`onlineexamh5new.zhihuishu.com/stuExamWeb.html`）的
  单选、多选、判断题，包括 closed shadow root 题干和 Vue `onChecked`
  选项状态。
- 填空题：依赖页面存在 `textarea`、文本 `input` 或 `contenteditable`
  输入框；按输入框数量要求 DeepSeek 返回同等数量的 `blanks` 数组。
- 填空客观题（自动批阅）及多空选词填空。
- 组合题：优先取当前小题最近的题干，并把上方公共 Directions / 材料作为上下文；
  `1.01` 这类题号也能识别。
- 听力题：提取 `<audio>` / `<source>` 的音频地址，转写整段音频后把转写文本
  和当前小题一起交给 DeepSeek 作答。

## 已知限制

- 智慧树页面结构更新后，题目提取规则可能需要调整。
- 新版页面的题干读取依赖 Chrome / Edge 扩展的
  `chrome.dom.openOrClosedShadowRoot` 接口；旧版浏览器可能无法读取
  closed shadow root 中的题干。另外，新版页面的选项按钮与翻页逻辑
  是按当前页面结构适配的，如果平台再次改版仍可能需要更新。
- AI 答案不保证 100% 正确，提交前请自行核对。
- 内置本地模型 `whisper-tiny.en` 只识别英语，且准确率低于大型云端模型；适合
  英语听力，不能可靠转写中文、日语等其他语言。
- 本地识别需要下载、解码和推理较长时间，期间状态提示不会按秒更新；请耐心
  等待并保持页面打开。识别完成后会自动继续作答。
- 最后一题不会自动提交；如需提交请手动点击“提交作业”。
