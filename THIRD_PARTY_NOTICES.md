# 第三方组件与许可说明

本扩展的 `vendor/` 目录包含以下随附组件，仅用于在本机完成英语语音识别：

| 组件 | 版本/文件 | 许可 | 来源 |
| --- | --- | --- | --- |
| Transformers.js（`@huggingface/transformers`） | 3.7.6 | Apache License 2.0 | <https://github.com/huggingface/transformers.js> |
| ONNX Runtime Web（`onnxruntime-web` / `onnxruntime-common`） | 1.22.0-dev.20250409-89f8206ba4 | MIT | <https://github.com/microsoft/onnxruntime> |
| OpenAI Whisper | `whisper-tiny.en` 模型架构与权重来源 | MIT | <https://github.com/openai/whisper> |
| `onnx-community/whisper-tiny.en` | 量化 ONNX 模型文件 | MIT | <https://huggingface.co/onnx-community/whisper-tiny.en> |

上述组件的完整许可文本保存在 `vendor/licenses/`：

- `transformers.js.LICENSE.txt`（Apache License 2.0）
- `onnxruntime.LICENSE.txt`（MIT）
- `whisper.LICENSE.txt`（MIT）

模型文件位于 `vendor/models/local/whisper-tiny.en/`。模型只在本机浏览器中运行，
扩展不会把该模型上传到任何服务器，也不会在运行时从 Hugging Face 下载模型。
