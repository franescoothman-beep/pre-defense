# 2026-12-13 W2 absence 范围收紧：§ 后章节名必须真实存在

## 目标

修掉一个"指标形同虚设"的缺陷：旧实现 `looksLikeRange = /\d+\s*[–\-~]\s*\d+/.test(scope) || /§/.test(scope)`
只要 scope 里出现 `§`，不管后面写的是 `§2` 还是 `§999`，一律判 **`scope 合法`**。
于是「查过 §999 不存在的章节」这种一眼假的声明也能通过，absence 的范围校验等于没有。

`§999` 这条必须挡住——它是官方 25%「可复现性」里"溯源是否真的在校验"的直接证据。

## 我的修改

`lib/locator.ts` 的 `verifyAbsence` 判定顺序改成四段（顺序不可换）：

1. scope 缺失 / 全空白 → `absence 缺少 scope`
2. `block_idx` 越界 → `block_idx 越界`
3. `strip(scope).length < 2` → `scope 未落在已知章节`
4. `hasSection` 命中（**原逻辑一字节不动**）→ `scope 合法`
5. 含 `§` → 切开逐块校验，**全体通过**才合法；任一失败返回
   `scope 未落在已知章节：未找到 §<chunk>`（保留旧前缀，天然不进 `rateOf` 分子）
6. 无 `§` 但含"数字-数字" → `scope 合法`（形式校验，已知局限）
7. 其余 → `scope 未落在已知章节`

新增 4 个模块内纯函数：`stripWs` / `sectionIndexOf` / `knownSections` / `matchesAnySection` /
`parseScopeChunks` / `chunkExists` / `cnNum`。

**`verified` 全程为 `null`**，`locator.test.ts:50` 钉死的契约一个字节没动。

## 实测（本机，2026-12-13）

| 判据 | 结果 |
|---|---|
| `§999 不存在的章节` | `scope 未落在已知章节：未找到 §999 不存在的章节`（旧：`scope 合法`） |
| `§2 数据与方法、§7 未来工作` | 判非法并指出 `§7`（不是"有一个对就行"） |
| `§3.2` | 仍合法（只校验顶层号，防过度收紧） |
| `npm test` | **479 / 0**（475 + S2 新增 4 条） |
| `npm run test:fixtures` | **51 / 0**（不变） |
| 6 条 fixture absence 的 reason | 与 S2.5 实测表**逐行一致**，无一条翻转 |
| `tsc` / `build` / 零 key 闭环 | 全通过，报告仍 75 分 |

## Bug 与修复过程（本轮最值得留档的部分）

收紧旁路后**立刻打红两条既有测试**，而且都不是"改断言就行"：

**① `gradeLocators：absence 的 scope 是范围写法(§3.2) → 合法`**
实际返回 `未找到 §3.2`。根因：该测试的 blocks 章节名是 `第三章 数据`（**中文数字**），
而 scope 写的是 `§3.2`（阿拉伯数字）。旧实现里 `§` 无条件合法，所以从没暴露过这个问题。
修法不是在测试里改成"预期非法"——那样等于把一条完全正确的引用判成编造。
正确修法是加 `cnNum()` 归一：`三` 与 `3` 视为同一章。只处理 1–99，超出范围原样返回
（宁可判不出，也不猜一个错的值）。另补回归 `S2 连带：中文数字章号`。

**② `verifyAbsence：scope 少了章节名里的句点时判非法`**
实际变成 `scope 合法`——**这是我把判定放宽了**，比红更危险。
根因：我最初把 `blocks[].section` 预处理成 `{no, name}` 后，
`matchesAnySection` 拿剥掉章节号的 `name`（`数据与方法`）做 includes，
于是 `2数据与方法部分` 这种**确实少了句点**的写法意外命中。
修法：`KnownSection` 增加 `full`（去掉空白的完整章节名，保留章节号），
`matchesAnySection` 改回拿 `full` 比 —— 与旧实现的判定面完全等价。
`no`/`name` 只给 `chunkExists` 用。

**③ 自己踩的调试坑**：先用 `idx:0/idx:2` 的跳号 blocks 调 `verifyAbsence(..., 2)`，
直接吃到 `block_idx 越界`，一度以为逻辑写错了。改成连续 idx 后才看到真实行为。
记一笔：`verifyAbsence` 的第三个参数是**块下标**，不是块内容。

## 遗留问题（必须写进 PDF §6，不许省略）

1. **范围写法仍无存在性校验**：`第 40–58 页`、`3-9 节` 只要符合 `\d+\s*[–\-~]\s*\d+` 就合法。
   flow 模式所有 block 的 `page` 都是 `null`，无从判断"文档是否真有 58 页"。
2. **`§2 到 §4` 挡不住**：`§2`、`§4` 各自都存在，区间本身不存在也合法（需要邻接关系，属语义校验）。
3. **`§2.9` 这类子节号不校验存在性**：只校验顶层号（`blocks[].section` 没有子节层级）。
4. **`scripts/eval.mjs:158` 的恒真缺陷未修**（`c.scope ? 'scope 合法' : 'scope 合法'`），
   `eval-result.json` 的 `absence_coverage 1/1` 仍不可信。属独立工单，本轮不动评测口径。

## commit

`fix(locator): absence 的 § 写法必须指向真实存在的章节`
