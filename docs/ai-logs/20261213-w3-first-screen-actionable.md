# 2026-12-13 W3 首屏可行动化：从"知道哪两条最危险"到"能点进去"

## 目标

首屏摘要此前能回答"最危险的两条是什么"，但**点不进去**：
`<li>` 里没有 anchor、没有 button、没有 onClick，`openSource` 只被左栏四维卡调用。
也**看不出这条是否已逐字核验**——而一条未通过机检的引文，其"风险 5/5"
可能来自模型看错原文。

契约 C1–C8（`01b-技术实施规格-S3S4.md` §1.2）：
深链跳到原文那一句、优先复核卡只放模型给的三样、纯函数选条、三态依据、
跨两列不破骨架、不新增 keyframes、旧报告不崩、空态有话说。

## 我的修改

1. **快照补字段**（S3-1/T1/T2）
   - `highRiskOf` 的 map 补 `locatorKind` / `scope`（W1 已先落 `verified`），
     形参类型同步加 `scope`。
   - `end/route.ts` 模型路径补 `locatorKind` / `scope`；兜底路径的 `claims.map` 补 `scope`。
   - **连带发现**：`loadClaimsOfDoc` 的 SQL 根本没 `select scope`，
     `ClaimRowFull` 也没有这个字段——不补的话 absence 卡片只能显示"未标注范围"，
     等于把 absence 最有说服力的部分丢掉。
2. **深链**（S3-3/T8/T10）
   - 报告页首屏每条 `<li>` 加 `.gh-link`，指向
     `/doc/{docId}?dim={dim}&claim={claimId}#claim-{claimId}`；
     absence 文案改「看缺在哪」，不给"高亮命中"的假暗示。
   - `doc/[id]/page.tsx`：`Claim` 补 `id`；解析 `claim` 参数；
     `useEffect` 里展开该块并 `scrollIntoView({block:'center'})`；
     卡片根元素加 `id={claim-${c.id}}`。
   - 落地时 claim 已不存在（材料重抽过）→ 如实提示并退化为维度筛选，不静默失败。
   - `doc.css`：`.card` 加 `scroll-margin-top: 60px`（顶部 54px 常驻横条会压住标题）。
3. **纯函数**（S3-4）`pickPriorityReview` 写入 `lib/report.ts`：
   `verified` / `pending` / `none` 三态，`verified` 态按
   `risk desc → suggestion 非空 → claimId asc` 定序，`alternates` 上界 2。
4. **优先复核卡**（S3-5/S3-6）跨两列，只放 `why` / `suggestion` / 状态徽 / 两个出口
   （卡内 `openSource` 快路径 + 深链权威路径），**不复述 `text`**；
   `why` 为空时显示固定文案，不留白也不编。

## 关于 C14 的一次真实拦截

第一版状态徽给"已核验"用了 `var(--green)`，被 `tests/stage4-ui.test.ts:87-97`
当场拦下（「risk 不许用临场表现的竹青」）。

这条测试是对的：**竹青整块属于临场表现**。优先复核卡讲的是材料风险，
让它借竹青，等于在风险侧偷偷引入表现的色阶，两套极性就混了。

改法不是让测试闭嘴，而是换一个**不占颜色语义**的信号：
实线墨色（确定）vs 虚线朱红深（存疑）。「实线/虚线」本来就是通用视觉约定。

## 验收实测（本机，2026-12-13）

| 判据 | 结果 |
|---|---|
| `npm test` | **490 / 0**（479 + S3 单测 6 条 + 静态断言 4 条） |
| `npm run test:fixtures` | **51 / 0**（不变） |
| `tsc` / `npm run build` | 通过 |
| **首屏摘要底边**（1365×783） | **597**（基线 410，视口 783）✔ 仍在一屏内 |
| 深链闭环（真点一次，CDP） | 首屏可点 → 落地认参 → 自动展开 → 滚入视口，**全通** |
| 400px 横向溢出 | **9 / 9 无溢出**（跨列卡片在窄屏自然退化为整行） |
| `high_risk` 快照 | `verified` / `locatorKind` / `scope` 三字段真实落库，absence 的 scope 带出 |
| 动效账 | 未新增 keyframes，`stage4-ui` 动效测试仍绿 |

新增 `scripts/probe-s3-deeplink.mjs`：真开无头 Edge、真点一次深链，
四条判据任一不过 exit 1。截图 `.shots/s3-report-first-screen.png` /
`s3-doc-deeplink.png`。

## Bug 与修复过程

- **`--green` 违反 C14**（见上）。这是本轮唯一一次测试变红，且是测试救了我。
- **焦点卡"看起来没变"**：`data-focus` 的 CSS 写的是改 `border-left-color` 为 `--red`，
  但**本页所有 quote 卡本来就是朱红左边线**，等于没改。
  用 CDP 量计算样式才确认：焦点卡与普通卡同为 `rgb(176,58,46)`。
  改法是用**宽度**（2px→4px）这个结构信号，不动颜色。**先量样式再改代码，省掉一次瞎猜。**
- **`scope` 字段根本不存在**：以为改 `end/route.ts` 就够了，实际 `loadClaimsOfDoc`
  的 SQL 里没有这一列，tsc 直接报 `Property 'scope' does not exist`。
  这是"数据源没打通却先写 UI"的典型顺序错误。

## 遗留问题

1. **`/upload` 与两个 `/session/*` 的整页一屏不达标**（38px / 160px / 49px 溢出）——
   **与本次改动无关**：这三个页面的文件我一行未动，是 demo 数据内容量造成的既有现象。
   报告页的判据是"摘要底边在一屏内"，不是整页一屏（该页内容量本来就要滑 3112px）。
2. **S3 必然触发视频重录**（判据 T3/T5）：改了 `app/report/[id]` 就是"评委看得见的东西"。
   本轮的边界控制是**把可见差异锁在摘要块内部**——封面带 → 覆盖条 → 轨迹 → 看板 →
   两栏 → 高风险 → 建议的顺序一字未动，`1.15fr/1fr` 两列比例未动。
3. **`pickPriorityReview` 在页面里有一份等价实现**：页面是 client component，
   拉 `lib/report.ts` 进 bundle 不划算。两份口径必须同步，服务端那份有单测钉着。
4. **W4 未做**：改稿复核闭环（MOCK 第二份样例、同屏四要素、重审文案）尚未开始。

## commit

`feat(report): 首屏可行动化——高风险条目可点回原文，新增优先复核卡`
