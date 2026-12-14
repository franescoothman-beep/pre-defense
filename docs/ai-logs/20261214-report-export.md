# 2026-12-14 · 报告导出 Markdown（已保存报告离线可读）

> 分支：`feat/report-export`（基于 `8cc4fe0`，不合并 main、不改已交付的 `v3.1-national-8cc4fe0` 标签）
> 性质：提交前新增功能；报告页入口，不改后端接口、数据库、判分口径和任何 fixture。

## 1. 目标

让评委或用户把报告页上**已经保存的那一场报告**带走：在报告页点「导出 Markdown」，下载一份可离线打开的 `.md`，保留总览分、四维评语与出处、高风险清单、改稿分差与人工复核、审议轨迹。导出只是展示层排版，**不调用模型、不重新判分、不改写原报告**；`revise` 的负分差和人工复核不能被导出过程篡改，`drill` 只比临场表现、不能夹带材料风险分差。

## 2. Prompt 原文

用户询问进度后明确授权：

> 执行吧 有时间剩就开发新功能

## 3. AI 输出摘要

- 新增 `lib/report-export.ts`：纯函数把服务端 `GET /api/reports/:id` 的 `ReportResp` 排成 Markdown；文件名安全化生成 `.md` 下载名；导出的原文定位链接在导出时基于 `window.location.origin` 生成。
- 报告页封面信息行新增「导出 Markdown」按钮，导出前重新读取一次已保存报告，确保人工复核采用服务端最新结论；显示下载成功 / 失败状态，失败不假报成功。
- 新增 12 项单测并把 README 复验数字从 553 更新到 565；未新增依赖。

## 4. 我的修改（按文件）

| 文件 | 改了什么 |
|---|---|
| `lib/report-export.ts`（新） | `reportToMarkdown(resp, { exportedAt, origin })`：优先导出服务端已保存的分数与计数，不重算；材料风险与临场表现分开写、各标高低方向；覆盖未出分维度而不是写 0；高风险清单保留 `quote` / `absence` 核验状态、追问、原因、建议和可回跳链接；`revise` 导出分差与人工复核；`drill` 不输出风险分差。文本先做 HTML 实体转义，再做 Markdown 行内和行首块级转义，模型文本不能伪造标题或 HTML。`exportFilenameOf` 清理路径分隔符、控制字符与多点串，限制长度并附报告 ID 前 8 位。 |
| `app/report/[id]/page.tsx` | 引入导出纯函数；新增 `exporting` / `exportState`；`exportMarkdown` 重新 GET `/api/reports/:id`（`no-store`），`Blob` + `URL.createObjectURL` 触发下载，完成后 revoke；成功显示 `已下载 Markdown`，失败用 `role="alert"` 显示错误；按钮 disabled 防重复点击；未使用 `dangerouslySetInnerHTML`。 |
| `app/report/[id]/report.css` | 封面信息行导出按钮与状态样式，仅走 token。 |
| `tests/report-export.test.ts`（新） | 12 项：两极口径与高低方向、未覆盖不写 0、引用核验状态保真、模型文本 Markdown 注入转义（伪造标题/引用/HTML）、文件名安全化、`revise` 分差/复核输出、`drill` 不输出风险分差、无 `dangerouslySetInnerHTML` 接线。 |
| `README.md` | 新增「报告导出 Markdown」使用说明；复验数字更新为 565 项。 |

## 5. Bug 与修复过程

### Bug 1 —— 伪造标题只转义了第一个 `#`（单测抓到）

首版 `escapeMarkdownText` 仅对行首的单个 `#` 加反斜杠。`## 伪造标题` 变成 `## 伪造标题`（第一个 `#` 前有反斜杠但第二个 `#` 紧跟其后，仍构成二级标题）。修复：对 `^\s{0,3}(#{1,6})(?=\s|$)` 的整个井号序列逐字符转义；同时保留 `>`、`+`、`-` 行首防护。

### Bug 2 —— 文件名残留 `..`（单测抓到）

清理路径分隔符后，`../论文` 仍留下连续点号。修复：清理阶段把 `\.{2,}` 压成单个点；扩展名点号保留。回归用例确认无 `..`、无路径分隔符、长度受控。

### Bug 3 —— 静态接线测试误伤既有注释（单测抓到）

测试用 `!page.includes('dangerouslySetInnerHTML')` 判断安全渲染，页头既有注释明确写着「不用 dangerouslySetInnerHTML」，造成假失败。修复：测试检查 JSX/HTML 的实际使用形态（`dangerouslySetInnerHTML=` 或属性赋值），不再匹配说明注释；产品安全约束本身未放宽。

### 验证中注意到的既有问题（非本次引入）

单独运行 `npx tsc --noEmit` 会被既有测试文件以 `.ts` 扩展名互相导入的 TS5097 等积压问题挡住；`npm run build` 自带类型检查且通过，最终以 build 作为门禁。未在本次顺手大改测试类型基础设施。

## 6. 验证记录

- 新增单测定向：12/12 通过；全量 `npm test`：565 / 565 通过；`npm run test:fixtures`：68 项检查 0 失败；`npm run build` 通过。
- 生产模式 `MOCK_LLM=1 npm start -- -p 31945`，用 Edge headless 真实验证 `/report/bb074ba5-7336-4d93-b1d9-9da13814be29`（改后重审）与 `/report/a4ed8ba0-96f0-43ae-8bb6-d097a7169122`（原稿）：
  - 下载文件 `verify-export-revise.md`（15398 字节）和 `verify-export-quick.md`（15930 字节）；改后报告含 `材料风险（越高越危险）：62 / 100`、`临场表现（越高越好）：58 / 100`、`全部材料风险：75 → 62（-13）`、`本次未再检出 1 条`、MOCK 说明与导出说明；原稿报告不含风险分差段。
  - 先在页面把人工复核点为「部分解决」再导出，下载文件是最新值；随后点回「未复核」并在服务端恢复，导出不重算分数。
  - 拦截报告 API 时页面显示 `导出失败：Failed to fetch` 的 alert 状态，按钮恢复可点。
  - 1440×800 桌面与 390×800 窄屏无横向溢出，导出按钮首屏可见可用。
- 验证脚本、截图和下载的 md 存放在 `国赛备赛/output/playwright/`，不纳入产品仓库。

## 7. 遗留问题

- 导出文件中的「在预演中定位原文」链接是导出时应用的 origin；本地导出指向 `http://127.0.0.1:…`，离线文件本身可读，回跳原文仍需原服务可访问。这是原链接语义，不是导出缺陷。
- `drill` 的导出只含临场表现，不含材料风险分差；本次浏览器实测覆盖 `quick` 与 `revise`，`drill` 分差缺失由单测覆盖。
- 功能在 `feat/report-export` 分支验证，尚未合并 main；正式提交仍需用户登录官方平台并上传。

## 8. 提交

分支 `feat/report-export`；提交说明：新增已保存报告导出 Markdown（README 使用说明、AI 协作记录、12 项单测与浏览器验证）。
