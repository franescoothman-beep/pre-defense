# 预演 Pre-defense · 质询台

> 上传论文 / 项目文档 / 简历 → 三位 AI 评委轮番质询 → 答辩风险报告。
> 核对引文，检查缺失范围，改稿重审后由人确认。

**参赛作品**：2026 第九届传智杯全国大学生数智创新与 AI 应用大赛 · AI创新应用挑战赛（赛道 id=10039，个人赛）
**选题**：官方推荐选题方向 1「多 Agent 协同工作流看板」示例中「多角色对抗质询系统」的落地实现。

国赛 v3.2 演示沿用原有答辩和开发录屏，补录质询记录回访与 Markdown 导出。真实模型端到端 31/31 来自旧版 8cc4fe0。新功能使用本地 MOCK 验证。

## 10 分钟复现

推荐使用 Node 24（实测 24.18.0）与 npm。首次安装需要网络或完整缓存。请保留可选依赖，以便 Next 和样式工具加载对应平台的二进制包。

```bash
git clone https://github.com/franescoothman-beep/pre-defense.git
cd pre-defense
npm ci
npm run demo
```

打开 http://localhost:3000，选择原始样例，进入快速评审。依次作答后打开报告，点击「查看原文」。再点「改完材料再看一次」，选择改后样例重审，核对未再检出的条目并选择复核结论。「再练一遍回答」使用原材料，只比较临场表现。

**可核对的结果**　原稿风险 75 分，计分 17 条，其中 15 条引文、2 条范围通过的缺失项。改后样例 62 分，未再检出 1 条，新增 1 条。演示使用固定剧本，改后评语按情境编写。两份示例用于复现流程，不能据此估计真实改稿收益。

![改稿重审和人工复核](docs/images/revise.png)

### 质询记录：把每一场找回来

关闭页面后，已出报告和还没答完的场次都能从首页的「质询记录」或 `/history` 找回。记录页只读展示本机保存的场次：材料名、模式、状态、时间，以及已出报告的材料风险 / 临场表现；改后重审会显示上一场到本场的风险变化和人工复核进度，同材料复练只显示临场表现，不显示风险分差。点「查看报告 / 继续这场质询」回到对应页面，点材料名打开原文；没有记录、加载中或读取失败都有独立状态。记录只存在本机 SQLite，不上传云端，也不重新调用模型或重算历史报告。

报告页顶部和末尾都能返回质询记录；真实模式下，上传页「已接入的材料」每一行都可点开继续。MOCK 模式仍会常驻角标，回放和真实模型的结论不混写。

![质询记录：本机保存的场次和两种分数方向](docs/images/history-v32.png)

### 报告导出 Markdown

在报告页的封面信息行点「导出 Markdown」，浏览器会下载一份可离线阅读的 `.md`：包含已保存的材料风险 / 临场表现总览、四维评语与核验出处、高风险清单、改稿分差与人工复核、审议轨迹。导出前重新读取一次服务端报告，只做展示层排版，不调用模型、不重新判分、不改写原报告；`drill` 只比较临场表现，不会出现材料风险分差。从本机 `localhost` / `127.0.0.1` 等地址导出时，「在预演中定位原文」会写成纯文本站内路径而不是可点击的本机链接，避免离线文件里留下访问不到的地址；公网部署的 origin 仍保留可点链接。

## 复算与开发过程

- [协同录屏与开发记录](docs/AI协同索引.md) 对应视频中的评委生成、流式输出和计分纠偏，另附两次界面缺陷复验。
- [实时模型评测](docs/eval/national/README.md) 留存两份输入、12 次响应与每次抽取的分母。同稿三次抽取得 72、71、73 分。技术文档节选上预演通过 4/5，通用提示词通过 9/9。样本未显示预演的命中率优势。
- [技术文档](docs/technical-doc.pdf) 说明如何将模型提出的疑点、程序的校验结果和人的复核判断分开。

在仓库根目录执行以下命令，无需填密钥。后两条用保存的响应复算评测。最后一条分别检查原文、引文长度和覆盖的段落数。

```bash
npm test
npm run test:fixtures
node --import ./tests/hooks.mjs scripts/national-evidence.mjs --replay
node --import ./tests/hooks.mjs scripts/audit-quotes.mjs
```

2026 年 12 月 14 日在 Windows 复验，577 项测试、68 项回放契约检查通过。开发服务运行时可另开终端运行 `node scripts/verify-demo-loop.mjs`。改稿和复核探针需将环境变量 BASE 设为实际服务地址，例如 PowerShell 中运行以下三行。探针会新增样例会话并写入测试复核，建议在干净副本中运行。

```powershell
$env:BASE = 'http://127.0.0.1:3000'
node scripts/verify-demo-revise.mjs
node scripts/verify-reviews.mjs
```

材料风险越高越需要复核。引文逐字命中权重 1.0，缺失范围通过权重 0.8，其他条目留作待核验。固定质疑点和规则即可复算风险分。真实模型重抽会改变质疑点。缺失范围通过仍需人工确认内容是否遗漏。

## 运行期模式切换（演示 ⇄ 真实）

页面顶部有分段切换条，**不重启服务**即可换模式：

| 档位 | 评委发言 | 上传 | 需要 key |
|---|---|---|---|
| 演示 · 零 key 回放 | 从 `fixtures/llm/` 顺序回放 | 只收内置样例 | 否 |
| 真实 · 实时模型 | 走 DeepSeek 实时生成 | 接受任意合法 PDF/DOCX | 是 |

它是**唯一总闸**：切换模式会同时改变「上传是否只收内置样例」和「评委发言走回放还是真模型」——服务端两道闸都从同一处取判定，所以不会出现"界面切了、服务端没切"的错位。

启动默认值仍由 `MOCK_LLM` 决定（`npm run demo` 强制演示，`npm run dev` 读取配置）。运行期覆盖只存在进程内存里，**重启后回到 `MOCK_LLM` 的默认值**。切换后页面会自动整页刷新，让角标、上传禁用态、报告页脚注都按新模式重渲。

> 切到真实模式但没配 `DEEPSEEK_API_KEY` 时，模型调用会返回 `E_NO_KEY` 并提示切回演示模式——不会静默失败，也不会拿假数据冒充真结果。

## 真实模式（可选）

```bash
# .env.local
MOCK_LLM=0
DEEPSEEK_API_KEY=sk-xxx
DEEPSEEK_BASE_URL=https://api.deepseek.com
MODEL=deepseek-chat
```

## 环境要求

| 项 | 值 |
|---|---|
| Node | 推荐 24，已在 v24.18.0 验证 |
| npm | ≥ 10 |
| 系统 | Windows / macOS / Linux 均可，**无需 MSVC、node-gyp、Python** |

## 如何减少本机编译需求

复现时请使用锁文件安装依赖。

1. **数据库用 Node 内置 `node:sqlite`**（`DatabaseSync`），不装 `better-sqlite3`——后者是原生模块，缺预编译就落到 MSVC 编译。业务层只经过 `lib/db.ts` 的 `q.*` 出口，换驱动只改这一个文件。
2. **PDF 用 `pdfjs-dist@5.4.149`，只做文本提取不渲染**——6.x 的可选依赖 `@napi-rs/canvas` 会拉一个 28MB 的原生 `.node`。本产品不需要渲染，所以用 `scripts/polyfill-canvas.mjs` 补 `DOMMatrix / Path2D / document` 的最小替身即可（运行时会出现一条 `Cannot load "@napi-rs/canvas"` 的提示，属预期，不影响结果）。**注意：不要用 `--omit=optional` 省这个包**（否则可能缺少本机编译组件）。
3. **DOCX 用 `mammoth`（纯 JS），不引入 `officeparser`**——后者捆绑 `tesseract.js`（WASM OCR），为"顺手支持 PPTX"背一个 OCR 引擎不划算。**PPTX 明确不支持**。

## 依赖清单

| 包 | 用途 | 备注 |
|---|---|---|
| `next@15.5.28` | 框架（App Router） | **锁 15，不升 16** |
| `react@19` / `react-dom@19` | UI | — |
| `zod@4` | LLM 输出契约校验 | — |
| `pdfjs-dist@5.4.149` | PDF 逐页取文本 | 保留可选依赖 |
| `mammoth` | DOCX 段落提取 | 流式定位 |
| `tailwindcss@4` | 样式 | 配色 token 在 `app/globals.css` |

## 目录

```
app/            页面与 API 路由（路由层只做 HTTP，业务全在 lib/）
lib/            parse / locator / state / report / llm / mock（核心是纯函数）
fixtures/       llm 回放剧本 + demo 内置样例
scripts/        spike-parse / record-fixtures / eval / test-fixtures
docs/ai-logs/   每个功能的 AI 协作记录（含 Bug 与修复过程）
```

## 已知不支持

- **扫描版（图片型）PDF**：不做 OCR，会返回可读错误提示
- **PPTX**：不支持，请另存为 PDF 或 DOCX
- **docx 没有"页"**：走 `flow` 模式，用 `§章节 + 逐字引用` 定位（这是设计决定，不是缺陷）

## 自检

```bash
npm run build           # 必须过
npm run test            # 运行项目测试
npm run test:fixtures   # 用当前 schema 校验全部回放剧本（三层：zod / 定位机检 / 评委锚点去重）
npm run demo            # 零 key 起服务（MOCK 回放，自动播种内置样例）
```

## 提交历史说明（关于首个 commit）

本仓库的**第一个 commit**（`chore: scaffold next15 + node:sqlite schema + pure-function core`）承担的是**阶段 0 的脚手架 + 数据模型 + 纯函数层 + 单元测试**四件事的一次性落地。

首版开发记录见 [项目初始化](docs/ai-logs/20261030-scaffold.md)。材料上传、流式提问、报告、改稿重审分别在后续提交中实现。可用 `git log --oneline --reverse` 按时间核对。

## 参考与原创声明

- **原创性**：本作品从零构建。开发过程中参考过若干本地既有项目的**架构思路**，但**未复制任何代码**；所有源码均为本次比赛中新写。
- **依赖**：见上方「依赖清单」，均为公开开源库。
- **许可证**：MIT，见 `LICENSE`。
