# 2026-12-13 · W4 改稿复核闭环（S4 槽位化 + 四要素 + 人工复核 + 零 Key 端到端）

> 会话起点：`ec73ae4`（W3 首屏可行动化）
> 本次交付：W4-A / W4-B / W4-C / W4-D / W4-E 全部完成

## 1. 目标

让零 Key 演示能走完**改稿重审**闭环：原版材料跑一场 → 出报告 → 拿改后材料再跑一场 →
报告里能看到风险分差、质疑点增删，并且**不把"系统没再检出"说成"用户已修好"**。

上位规格：`国赛备赛/方案v2/01b-技术实施规格-S3S4.md` §2（S4）。

## 2. Prompt 原文

本次无新增 LLM prompt 开发（fixture 的评语是照规格重写的内容，不是重新录制的模型输出）。
关键约束来自项目铁律 3：「所有 LLM 输出必须过 zod 校验，且 locator 必须过机检」。

## 3. AI 输出摘要

由本会话（Claude Code）逐块实现，未使用其他 AI 生成代码。

## 4. 我的修改（按块）

### 4.1 W4-A 内置样例槽位化

| 文件 | 改了什么 |
|---|---|
| `scripts/make-revised-sample.py`（新） | 生成改后稿 docx：**原句逐字保留、只在后面补回应**（补语料来源、留出集、Kappa 0.86、基线口径、主观评价自我限制） |
| `scripts/dump-revised-blocks.mjs`（新） | 用**产品自己的 `lib/extract.ts`** 导出 blocks，不手写（手抄必漂移） |
| `scripts/make-revised-seed.mjs`（新） | 由原种子 + 补丁表 + 改后 blocks 生成种子；verified/quote/section 由 `attachLocator` 实跑得出 |
| `lib/demo.ts` | 白名单升级为 `DEMO_SAMPLES`（slot/label/hint），保留 `DEMO_FILES` 兼容；新增 `demoSampleOf` / `demoSampleByContentHash` / `mockBaseOf` |
| `lib/seed-sync.ts` | 从"一份种子"扩到"按槽位各一份"；新增 `demoSlotOfDoc`（内容指纹反查槽位） |
| `scripts/demo.mjs` | `seedIfMissing` 改为按 `DEMO_SAMPLES` 循环灌两份；错误提示说清缺哪一份 |
| `app/api/demo/route.ts` | 支持 `?slot=`，返回 `samples` 清单（前端列两条入口） |
| `app/upload/page.tsx` | 演示模式从**整体禁用**改为**白名单**：input 不再 disabled，选到别的文件由服务端拒绝并展示 `E_MOCK_NOT_DEMO` |
| `app/api/docs/[id]/claims/route.ts` | 循环内传 `replaySeq: mockBaseOf('claims', slot) + i` |
| `app/api/sessions/route.ts` | `personas` 传 `replaySeq: mockBaseOf('personas', slot)` |
| `app/api/sessions/[id]/end/route.ts` | `report` 传 `replaySeq: mockBaseOf('report', slot)` |
| `fixtures/llm/{claims,personas,report}.json` | 各追加 slot 1 条目（**只追加，git diff 246 行新增 / 0 行删除**） |
| `scripts/test-fixtures.mjs` | 机检按槽位选 blocks；锚点层改为**按槽位分别**校验（不是简单并集） |

### 4.2 W4-B 四要素 + 去结论化 + 截断自证

| 文件 | 改了什么 |
|---|---|
| `lib/report.ts` | `Delta` 加 `prevOverall/nowOverall/comparable/changed`；`ClaimDiff` 加四个 `*Total`；导出 `claimKey` |
| `app/report/[id]/page.tsx` | `DeltaBlock` 升级为四要素自包含块（`id="delta"`）；计数一律走 `*Total` 并显式写「只列前 N 条」；「补上原文」→「本条由缺失类变为可引原文」 |
| `app/report/[id]/report.css` | `.delta` 加 `scroll-margin-top:60px`；新增 `.delta-overview` / `.delta-comparable` / `.cd-trunc`（只用 token） |

### 4.3 W4-C 人工复核三态

| 文件 | 改了什么 |
|---|---|
| `lib/db.ts` | 新增 `report_reviews(report_id, claim_key, verdict, note, updated_at)`，**不动 reports 表** |
| `lib/review.ts`（新） | 四态枚举、备注清洗（去控制字符 + 截 200 字）、`reviewsForItems` 缺省 unreviewed、`upsertReview` |
| `app/api/reports/[id]/reviews/route.ts`（新） | PATCH upsert；越界 verdict → 400；报告不存在 → 404 |
| `app/api/reports/[id]/route.ts` | GET 附带 `context.reviews` |
| `app/report/[id]/page.tsx` | 每条「本次未再检出」行尾四态开关，**默认「未复核」**，不做乐观更新 |

### 4.4 端到端验证脚本

| 文件 | 作用 |
|---|---|
| `scripts/verify-demo-revise.mjs`（新） | 零 Key 走 quick → revise，断言 11 项（评委数、delta 维度、总分下降、可比性、增删、截断自证、文案、四要素同 DOM、幂等） |
| `scripts/verify-reviews.mjs`（新） | 复核接口 12 项断言（默认未复核、可写可读、越界 400 不落行、**reports 行逐字节不变**、备注截断） |

## 5. Bug 与修复过程（本次最重要的一节）

### Bug 1 —— `claims.id` 是全局主键，两份种子共用 id 直接撞键（P0，实测抓到）

**现象**：`npm run demo` 打出 `[demo] 灌库失败（已回滚）：UNIQUE constraint failed: claims.id`，
槽位 1 整笔事务回滚，改后样例根本没进库。

**根因**：第一版让改后稿**沿用原版的 claim id**（"同一个锚点还是同一条质疑点，沿用天经地义"）。
但 `claims.id` 是 `CREATE TABLE claims(id TEXT PRIMARY KEY, ...)` ——**全表主键**，
不是 `(doc_id, id)` 复合主键。两份材料各 17 条，共用 id 必撞。

**修法**：新增 `deriveId(originalId) = sha256('revised:' + id)` 格式化成合法 UUIDv4。
确定性保证"每次生成一样"（R2 要求的 id 固定），派生保证"与任何其它 id 都不同"。
同时在种子里存 `originId`，让 fixture 生成脚本能按"原 id 前缀"找回对应条目。

**为什么这个坑值得记**：表现是"改后样例静默没灌进去"，日志只有一句回滚警告。
用户点「改完材料再看一次」才发现找不到第二份样例 —— 而那时已经不知道该查哪。

### Bug 2 —— 我按"段落主题"给 fixture 分批次，block_idx 落到批次外（P1，自检抓到）

**现象**：`add-slot1-fixtures.mjs` 自检报
`FAIL claims slot1 batch0：block_idx=6 不在 [3,4] 内`。

**根因**：我按"§2 一批、§3 一批"分组。但产品的 `batchesOf` 是按 **usable blocks（≥12 字）以 BATCH_SIZE=5 切片**，
改后稿实际分片是 `[1,3,4,6,7]` 与 `[8,10]`。
按主题分组会让 `block_idx` 落在批次外，而路由里 `if (!batch.includes(c.block_idx)) continue;`
会**静默丢弃**这些条目 —— 不报错、不崩，只是抽出来的质疑点少一半。

**修法**：`add-slot1-fixtures.mjs` 改为 `await import('../lib/prompts/claims.v1.ts')` 调真实的 `batchesOf` 现算，
并加自检"每条 claim 必须恰好落进一个批次"。

### Bug 3 —— `test:fixtures` 拿原版 blocks 校验改后稿的 quote（P1，闸门抓到）

**现象**：4 项失败，其中两条 quote「未命中」——而那两条在改后稿里明明存在。

**根因**：`BLOCKS` 只读 `sample-paper.blocks.json`。改后稿的 quote 里有
「另留出 200 条未见样本」这类**原版没有的句子**，拿原版 blocks 校验必然不命中。
反过来若简单放宽成"任一份命中就算过"，就再也发现不了"某条 quote 指错了材料"。

**修法**：引入 `slotOfSeqIndex(phase, index)`，用**运行时的基址表** `mockBaseOf` 反推每条 seq 属于哪个槽位，
再按槽位选 blocks。这样这份脚本同时成了基址表的第二道校验 ——
一旦有人往 fixture 里插条目却没更新 `mockBaseOf`，错位会在这里被抓住。

### Bug 4 —— `reports` 表的主键是 `session_id`，不是 `report.id`（P1，验证脚本假失败）

**现象**：`verify-demo-revise.mjs` 报 `context.overallRisk 不是数字（实得 null）`。

**根因**：我写 `end.report.id`，取到 `undefined`，再 `GET /api/reports/undefined` → 404 → 读不到 context。
`reports` 表主键就是 `session_id`（一场会话一份报告），而 `overallRisk` 在 `context` 里、不在 `material_risk.overall`。

**修法**：改为 `end.reportId ?? sessionId`，并从 `context.overallRisk` 取总分。
**这个区别很重要**：一个只影响脚本的错，不能写进"产品缺陷"。

### Bug 5 —— 文案检查器把注释当实际文案，报了假阳性（P2）

**现象**：检查器说报告页含「改掉了」，实际那是注释在解释"为什么不能写改掉了"。

**修法**：先剥掉 `//` 与 `/* */` 注释，只判**真正会渲染出来的字符串**。
把守规则的说明当成违规本身，是这类静态检查最常见的假阳性。

### Bug 6 —— 「已解决」是合法的复核标签，不是系统结论（判据修正）

**现象**：加了 W4-C 的四态开关后，文案检查器又红。

**判断**：`REVIEW_LABEL.solved = '已解决'` 出现在**用户可点的按钮**上，
语义是"人来判这条已经解决"——这正是产品要的东西。
被禁的是**系统自己下结论**（"系统说这条已解决"）。两者区别不在字面，而在**说话的主体**。

**修法**：判据改准 —— 禁系统陈述句里的结论性措辞；
「已解决」只允许出现在 `REVIEW_LABEL` 定义处（逐处计数核对）；
「默认必须是未复核、不许预勾已解决」由 `tests/reviews.test.ts` 单独守。
**这是一次判据修正，不是放宽。**

### Bug 7 —— `/upload` 首屏从 783 涨到 935，probe-viewport 判红（P1，闸门抓到）

**根因**：加改后样例后 mock-block 从 341px 涨到 503px（两段说明 + 两张带 hint 的卡片），
且「已接入的材料」列表因库里常驻两份样例多出两行。

**修法（两步，都不是删信息）**：
① 标题内嵌说明、样例卡片改单行紧凑布局、收紧内边距与行高 → 935 → 840；
② 演示模式下隐藏「已接入的材料」列表（它和上方 `.mb-samples` 两个入口**完全重复**；
真实模式保留）。→ 783，**5/5 达标**。

## 6. 闸门实测（全部在本机实跑，非估算）

| 项 | 结果 |
|---|---|
| `npm test` | **548 pass / 0 fail**（W3 后为 490，本次 +58） |
| `npm run test:fixtures` | **68 项 / 0 失败**（原 51，+17） |
| `npm run build` | ✅ Compiled successfully |
| `npx tsc --noEmit` | 除全仓历史 TS5097（`allowImportingTsExtensions`）外**零新增错误** |
| `verify-demo-loop`（quick） | ✅ 3 问 / 3 评委 / history 5 条 |
| `verify-demo-revise` | ✅ quick 3 问 → revise 3 问 · **delta 2 维** · **总分 75 → 62** · 未再检出 1 条 / 新出现 1 条 |
| `verify-reviews` | ✅ 12 项全过，含 **reports 行逐字节不变** |
| `probe-viewport`（1365×783） | **5/5 达标**（`/upload` 783、报告页首屏摘要底边 **597** 不变） |
| `probe-mobile`（400px） | **5/5 无横向溢出** |

### fixture 只追加不重排的机器证据

`git diff --numstat fixtures/llm/` = `95 0` / `43 0` / `108 0`（新增 246 行、**删除 0 行**）。
另加 sha256 冻结断言（`tests/mock-slot.test.ts`）：
`claims 2 → ead53b8b` / `personas 1 → adc082b0` / `question 3 → aded455a` / `evaluate 5 → 8ea85fd8` / `report 1 → aa22cf01`。

### 改后样例的数字（可复算）

| 维度 | 原版 | 改后 |
|---|---|---|
| logic | 75 | 75（**故意不动**，`diff===0` 被丢弃，证明"分数没变就不显示"活着） |
| evidence | 82 | 57 |
| depth | 67 | 58 |
| expression | — | — |
| **总分** | **75** | **62** |
| 质疑点 | 17 | 17（删 1 加 1 · 仍在 16 · 风险下调 7 · 缺失转可引 1） |

## 7. 遗留问题

1. **fixture 里的改后稿评语是照规格手写的，不是真实模型录制的**。
   数字（75→62、7 条下调）是产品纯函数实算的，可复算；但评语文案是人工撰写的。
   若要"全部由真实模型产生"，需要真实 key 跑一场改后稿的 report 并重录 `report.json` 的 slot 1。
   **当前不影响零 Key 演示的诚实性**：MOCK 角标全程在，README 已写明这是录制回放。
2. `generate-revised` 相关脚本没有进 package.json 的 scripts（保持"临时生成工具"的定位）。
   若希望评委能一键重生成，需要加 `npm run demo:revised`。
3. `npx tsc --noEmit` 的全仓 TS5097 是历史噪声（测试文件用 `.ts` 扩展名导入，
   而 tsconfig 没开 `allowImportingTsExtensions`）。本次未修 —— 修它要么改 tsconfig、
   要么动 35 个测试文件的 import，属于独立的清理工单。

## 8. commit

见本次提交：`feat(revise): 改稿重审闭环——内置样例槽位化 + 四要素 + 人工复核 + 零 Key 端到端`
