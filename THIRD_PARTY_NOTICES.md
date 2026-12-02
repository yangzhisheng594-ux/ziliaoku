# 第三方组件与许可证声明

资料哭（ZILIAOKU）自身代码以 MIT 许可发布（见 LICENSE）。下面是直接依赖、内嵌代码与随包分发的模型/数据，全部保留原版权与许可证。

## 一、内嵌或移植的代码

| 组件 | 上游 | 许可证 | 我们的用法 | 是否修改 |
| --- | --- | --- | --- | --- |
| 长江雨课堂 CLI | [IoneVesper/changjiang-yuketang-cli](https://github.com/IoneVesper/changjiang-yuketang-cli) | MIT | `src-tauri/connector/changjiang_yuketang_cli.py` 为上游代码副本；`yuketang_connector.py` 在其外层包一层本地 HTTP 服务，负责扫码授权、课程列表、课件下载与入库回调 | 有：加了本地服务层与错误处理，上游文件本体尽量少动；原 `LICENSE.txt` 保留在同目录 |

> 上游是 **CLI 工具**，不是 MCP Server。电脑版没有使用任何雨课堂 MCP；`/status`、扫码、拉课、下载全部由这个本地连接器完成。

## 二、随安装包 / APK 分发的模型与二进制

| 组件 | 上游 | 许可证 | 说明 |
| --- | --- | --- | --- |
| sherpa-onnx（运行时 + Python 绑定 + Android AAR） | [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) | Apache-2.0 | 桌面 sidecar 与安卓 `LocalAsr.kt` 都靠它做流式识别；Android 用社区打包的 `com.bihe0832.android:lib-sherpa-onnx`（Maven Central，内含 arm64 `.so`） |
| Paraformer 流式中文模型（`encoder.int8.onnx` / `decoder.int8.onnx` / `tokens.txt`） | sherpa-onnx 官方模型库（ModelScope / Hugging Face 镜像） | Apache-2.0 | 桌面与安卓共用同一套 int8 模型，合计约 226 MB |
| CAM++ 说话人向量模型（`campplus.onnx`） | 3D-Speaker / sherpa-onnx 模型库 | Apache-2.0 | 说话人聚类为**实验性**功能 |

## 三、主要依赖

**前端**：React 19 (MIT)、Tauri 2 (MIT OR Apache-2.0)、pdfjs-dist (Apache-2.0)、docx-preview (Apache-2.0)、xlsx (Apache-2.0)、mammoth (BSD-2-Clause)、pptx-preview (ISC)、jszip (MIT OR GPL-3.0-or-later，本项目按 MIT 分支使用)、dompurify (MPL-2.0 OR Apache-2.0)、lucide-react (ISC)、@supabase/supabase-js (MIT)。
**构建/测试**：Vite (MIT)、Vitest (MIT)、TypeScript (Apache-2.0)、oxlint (MIT)。
**Rust**：Tauri 2 及官方插件 (MIT OR Apache-2.0)、serde (MIT OR Apache-2.0)、tauri-plugin-sql/fs/dialog/shell/log (MIT OR Apache-2.0)。
**Python（连接器）**：sherpa-onnx (Apache-2.0)、requests (Apache-2.0)、标准库其余部分。

## 四、明确没有使用的许可证类型

- 未引入 GPL / AGPL / SSPL 代码。（调研中排除：TranscriptionSuite 为 GPL-3.0，见 `docs/OPEN_SOURCE_RESEARCH.md`）
- 未复制任何第三方项目的 Logo、图标或专有视觉资产；界面为自绘，图标来自 lucide（ISC）。

## 五、如果要再引入新依赖

1. 先查 LICENSE，GPL / AGPL / PolyForm / 商业限制类必须单独评估并记录结论；
2. 在本文件表格里补一行：组件、上游地址、许可证、用法、是否修改；
3. 修改过的上游文件保留原版权头，并在同目录放原 LICENSE。
