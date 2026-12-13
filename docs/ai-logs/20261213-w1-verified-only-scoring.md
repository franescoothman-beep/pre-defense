# 2026-12-13 W1 计分口径统一：未核验 quote 不再进风险分的分子分母

## 目标

修掉一个真缺陷：旧口径给未核验的 quote 记 **0.5 权重**，看起来是"打折的可疑证据"，
实际权重在 `num` 与 `den` 里同时出现会被约掉——**单独一条未核验 quote 也能算出 100 分**。
于是一份材料里只要有一条引文没过逐字机检，它就以满分姿态进入风险分，而页面上同时写着"未核验"。
这比漏算更糟：它把不可核实的结论包装成了最危险的结论，且与 `作品介绍.md:62`
「未命中不会进入报告的算分口径」直接矛盾。

口径由 `国赛备赛/方案v2/04-口径裁定与实测复算.md` 裁定为 **v2a**：
未核验 quote 不计分，**absence 仍按 0.8 计入**（不是 v2b）。
实测裁定结论：v2a 下 demo 与 fixture 总分都仍是 75，历史数字零失效。

## 我的修改

1. `lib/report.ts`
   - `weightOf` 返回 `number | null`：absence → 0.8，`verified === 1` → 1.0，其余 → `null`（不参与计分）。
     用 `null` 而不是 `0`，让"这条被跳过"在代码里显式可读，避免评审把它读成"零权重参与"。
   - `aggregateMaterialRisk` 循环内 `if (w === null) continue`，并新增 `scored` / `pending` 两字段。
   - `overallOfCells` 权重从 `claims` 换成 `scored`；旧报告缺 `scored` 时退回 `claims`，
     保证 v1 历史报告的读数不被重算成另一个数。
   - `parseRiskCells` 读到 `scored`/`pending` 缺失时**不补 0**，保留 `undefined`——
     这是"这份报告产生于 v1 口径"的唯一凭据。
   - `boardOf` 的 `BoardCell` 补 `scored`/`pending`；`count` 保持全量。
   - `highRiskOf` 输出补 `verified`（**不过滤**：未核验条目最该人工复核，藏起来与溯源主张相反）。
   - `Delta` 新增 `caliberMismatch`；`deltaFor` 在「v1 前测 + v2a 后测」时清空 `risk` 并打标。
2. `app/api/sessions/[id]/end/route.ts`
   - 拆 `hasClaims`（有条目）/ `hasScored`（有已核验条目），`covered` 改用 `hasClaims`，
     新增 `scoredCovered`。
   - comment 三分支，新增 `unscoredComment()`：「有 N 条质疑点但本次无一条引文通过机检，
     因此不出风险分。未核验不等于零风险。」
   - 落库补 `scored` / `pending` / `scoredCovered`；两条 `high_risk` 分支都补 `verified`。
   - **路由侧不加任何 filter**：口径唯一权威判定是 `weightOf`，两处各写一套会出现
     "路由滤一次、函数滤一次、计数少一半"的经典错位。
3. `app/api/reports/[id]/route.ts`：`context.totals = { scored, pending, caliber }`，
   `caliber` 判据是「material_risk 里有任何一格缺 `scored`」→ `'v1'`，否则 `'v2-verified-only'`。
   零迁移：字段进 `material_risk` 的 JSON 内部，`lib/db.ts` 不动。
4. `app/report/[id]/page.tsx` + `report.css`
   - 摘要卡与左栏卡新增第四种状态「有条目但未出分」（既不是"材料无此维"，也不是 0 分）。
   - 计数条「计分 N 条 · 待核验 M 条 · 共 K 条质疑点」。
   - 高风险条目「未核验」角标。
   - 跨口径提示块；「改掉了 N 条」改为「本次未再检出 N 条」。
   - 新增样式只走 `globals.css` 的 token，无十六进制。
5. `scripts/probe-stage5.mjs`：探针复算口径同步为 v2a（否则探针与产品不一致）。

## 验收实测（本机，2026-12-13）

| 判据 | 结果 |
|---|---|
| `npm test` | **475 / 0**（467 + S1 新增 8 条） |
| `npm run test:fixtures` | **51 / 0**（不变，口径不碰 schema） |
| `npx tsc --noEmit -p tsconfig.check.json` | 0 错 |
| `npm run build` | 通过 |
| 单条 `verified=0, risk=5` | `risk_score: null` / `scored: 0` / `pending: 1`（旧口径为 100） |
| 混合 已核验 risk5 + 未核验 risk1 | `100`（旧口径 33） |
| demo 总分 | **75**，四维 logic 75 / evidence 82 / depth 67 / expression null |
| fixture 总分 | **75**，四维 logic 79 / evidence 82 / depth 56 / expression null |
| 零 key 闭环 `verify-demo-loop.mjs` | 走通，3 问 3 评委，报告 75 分 |
| 报告两次读取 | 字节级一致（报告不可变） |
| `context.totals` | `{scored:17, pending:0, caliber:'v2-verified-only'}` |

**「75 → 75」与 01 号规格、04 号裁定的实测完全一致**；未出现 01b 的 73（那是 v2b，未采用）。

## Bug 与修复过程

- **自己写错了一版测试**：T4/T5 起初按 v2b 写成"absence 不进分子分母"，跑出
  `100 !== null` 与 `56 !== 100` 两红。查 `04-口径裁定` 第 0 节才确认裁定是 **v2a**
  （absence 仍 0.8）。改成 v2a 断言后全绿，并在 T4 注释里写死"若这里变 null，说明有人
  顺手改成了 v2b，demo 总分也会掉到 73"——把口径边界钉进测试，而不是只写在文档里。
- **`d.risk.every(...)` 的空数组陷阱**：`tests/report.test.ts` 原来只写
  `assert.ok(d.risk.every(...))`，口径一改 `d.risk` 会变空数组，`every` 对空数组恒真，
  这条测试从此再也拦不住回归。补了 `assert.equal(d.risk.length, 1)`。
  这是本轮评审点名"比红更危险"的失效形态。
- **`npm run build` 起初失败**：`Cannot find module '../lightningcss.win32-x64-msvc.node'`。
  与本次改动无关——本机 `node_modules` 是按 `--omit=optional` 装出来的，
  Tailwind 的 oxide 原生包缺失。用 `npm i --no-save lightningcss-win32-x64-msvc@1.30.1`
  补齐后 build 通过；`--no-save` 保证 lockfile 不被改动。
  **这条也暴露了 README 与 `--omit=optional` 的自相矛盾，属 W6 的三处硬伤之一，本轮不修。**

## 遗留问题

1. **W2 未做**：`§999 不存在的章节` 仍被判 `scope 合法`（`lib/locator.ts:119-121` 旁路）。
   本轮的 `unscoredComment` 因此不能宣称"范围已校验"。
2. **跨口径分差只在出报告时判**：`deltaFor` 依赖上一份报告缺 `scored`。若将来有人
   给历史报告回填 `scored`，这条保护会失效；PDF 局限段需写明"v1 报告永久保留旧口径"。
3. **报告页新增样式未做 125% 视口回归**：`docs/shots/` 的截图脚本未重跑，
   W3 首屏改动时会一并验。
4. **`scripts/eval.mjs:158` 的恒真缺陷未修**（`c.scope ? 'scope 合法' : 'scope 合法'`），
   导致 `eval-result.json` 的 `absence_coverage 1/1` 不可信。属独立工单，本轮不动评测口径。

## commit

`fix(report): 未核验 quote 不再进入风险分的分子分母`
