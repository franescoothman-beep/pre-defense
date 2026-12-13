// scripts/make-revised-seed.mjs —— 由原种 + 补丁表 + 改后 blocks 生成「改后稿」种子
//
// 【为什么要生成而不是手写】
// 改后样的种子必须满足三条硬约束，手写几乎必然违反其中之一：
//   1) **claim id 必须固定**（不能是运行期 randomUUID）——
//      否则 personas 回放的 opening 锚点全部落空 → 建会话 502 E_NO_ANCHOR，
//      而且重抽一次又会偶发成功，是这类 bug 里最难查的一种；
//   2) **每条 quote 必须在改后稿里逐字命中**——
//      否则 verified=0，该条不进风险分的分子分母，演示会变成"改完材料风险没降"；
//   3) **维度分布必须与原版同序**（evidence 7 / depth 6 / logic 4）——
//      planSeats 按维度条数降序排席位，分布一变席位序就变，
//      「第 i 位评委 ↔ 第 i 席」按下标对齐就错位（2026-11-15 那场只剩 1 位评委的事故）。
// 所以这里不抄数字：施加补丁表之后，用产品自己的 attachLocator 对改后 blocks 重跑一遍机检，
// verified / quote / section / page 全部由运行时口径算出来。
//
// 用法（在 rehearsal 目录下）：
//   node scripts/make-revised-seed.mjs
// 产物：scripts/seed-demo-data.revised.json

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && !/\.(ts|tsx|mts|cts|js|mjs|cjs|json|css)$/.test(specifier)) {
      for (const ext of ['.ts', '.tsx', '/index.ts']) {
        try {
          return nextResolve(specifier + ext, context);
        } catch {
          /* 试下一个后缀 */
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { attachLocator } = await import('../lib/locator.ts');

const cwd = process.cwd();
const SRC_SEED = path.join(cwd, 'scripts', 'seed-demo-data.json');
const BLOCKS = path.join(cwd, 'fixtures', 'demo', 'sample-paper.revised.blocks.json');
const DOCX = path.join(cwd, 'fixtures', 'demo', 'sample-paper.revised.docx');
const OUT = path.join(cwd, 'scripts', 'seed-demo-data.revised.json');

// 改后稿的 doc id **固定**（不用 randomUUID）：
// demo.mjs 灌库即用这个 id，personas/report 回放靠 content_hash 反查槽位。
const REVISED_DOC_ID = '5c1e7a02-9b3d-4f6a-8d21-7e4c0b9a6f13';
const REVISED_NAME = 'sample-paper.revised.docx';

/**
 * 改后稿的 claim id **必须与改后稿的锚点一一对应，且与全表唯一**。
 *
 * 【这里踩过一个真坑，必须记住】
 * 第一版直接沿用了原版的 claim id（"同一个锚点还是同一条质疑点，沿用 id 天经地义"）。
 * 结果 `npm run demo` 立刻报 `UNIQUE constraint failed: claims.id`：
 * **claims.id 是 claims 表的全局主键，不是 (doc_id, id) 复合主键**。
 * 两份材料各有自己的 17 条 claims，共用一个 id 就必然撞键，第二份种子的整笔事务回滚。
 * 表现是"改后稿静默没灌进去"，而日志里只有一句回滚警告 ——
 * 用户点「改完材料再看一次」才发现找不到第二份样例。
 *
 * 【所以改成：确定性地派生新 id】
 * 用 sha256(原 id) 重新格式化成一个合法 UUID（RFC 4122 v4 位型）。
 * 确定性保证"每次生成的结果都一样"（这是 R2 要求的 id 固定），
 * 派生保证"与其它任何 id 都不同"。
 * 同时把原 id 记进 `originId`，让 fixture 生成脚本能按"原 id 前缀"找到对应条目 ——
 * 否则改完 id 之后，personas/report 里那些按原 id 前缀写的引用就全失配了。
 */
function deriveId(originalId) {
  const h = createHash('sha256').update(`revised:${originalId}`).digest('hex');
  // 拼成 8-4-4-4-12，并把 version 位设为 4、variant 位设为 8..b（合法 UUIDv4 形状）
  const s = h.slice(0, 32).split('');
  s[12] = '4';
  s[16] = ['8', '9', 'a', 'b'][parseInt(h[16], 16) % 4];
  const hex = s.join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * 补丁表：id 前 8 位 → 改动。
 *
 * 【改动设计的唯一原则：原句逐字保留，只在后面补回应】
 * 重写原句会让 integrity 立刻崩（见 make-revised-sample.py 的说明）。
 */
const PATCH = {
  // absence → quote：材料补了标注一致性检验，这条从"缺失类"变成"可引原文"
  '235eef4d': {
    locator_kind: 'quote',
    scope: null,
    risk: 4,
    block_idx: 6,
    quote: '准确率的判定方式为两名同学独立标注，分歧由第三人仲裁，一致性 Kappa 为 0.86',
  },
  // 材料里补了留出集 / 基线口径 / 语料来源，对应质疑的风险下调
  '49f7db76': { risk: 3 },
  '5d67f01d': { risk: 3 },
  'bd535396': { risk: 3 },
  '12d01fee': { risk: 3 },
  '081dd30c': { risk: 3 },
  'e038d24a': { risk: 4 },
};

// 材料补了语料来源说明，这条质疑在改后稿不再成立
const DROP = '93dab024';

// 新增一条：改稿会带出新问题（"补了留出集，但规模与划分规则仍未交代"）
// 只有"删"没有"加"，重审报告的「新出现」永远为 0 —— 那才是最不像真实改稿的一面。
//
// 【为什么它的 id 也要派生】它同样进 claims 表，同样受"全局主键"约束。
// 第一版给它一个手写的字面量 id，看起来"与其它 id 不同"就安全了，
// 但它也走 deriveId 之后，originId 必须指向**它自己**——
// 因为它在原版里没有对应条目，若 originId 仍留着手写值，就会指向一个不存在的原版 claim。
const NEW_CLAIM = {
  id: 'd4b1c8e6-2a37-4f59-9c8e-5b1a7d3f2048',
  type: 'method',
  dimension: 'evidence',
  risk: 3,
  text: '补了留出集，但留出集规模与划分规则仍未交代',
  locator_kind: 'quote',
  block_idx: 6,
  quote: '我们另留出 200 条未见样本作为独立测试集',
  page: null,
  section: '3. 实验与结果',
  scope: null,
};

const seed = JSON.parse(fs.readFileSync(SRC_SEED, 'utf8'));
const blocksDoc = JSON.parse(fs.readFileSync(BLOCKS, 'utf8'));
const blocks = blocksDoc.blocks.map((b) => ({ idx: b.idx, page: b.page, section: b.section, text: b.text }));

const sha256 = createHash('sha256').update(fs.readFileSync(DOCX)).digest('hex');

// ── 施加补丁 ────────────────────────────────────────────────────────────────
const kept = seed.claims.filter((c) => !c.id.startsWith(DROP));
const patched = kept.map((c) => {
  const p = PATCH[c.id.slice(0, 8)];
  return p ? { ...c, ...p } : { ...c };
});
const sourceClaims = [...patched, NEW_CLAIM];

// ── 用产品口径重跑机检（不看补丁表里写的，以运行时为准）────────────────────
const out = [];
const recheck = [];
for (const c of sourceClaims) {
  const { locator, result } = attachLocator(blocks, {
    kind: c.locator_kind,
    block_idx: c.block_idx,
    quote: c.quote ?? '',
    scope: c.scope ?? undefined,
  });
  if (!locator) {
    // block_idx 越界：直接失败退出，不许悄悄丢掉一条（丢了就是静默改小分母）
    console.error(`[revised-seed] ${c.id.slice(0, 8)} 的 block_idx=${c.block_idx} 越界，改后稿只有 ${blocks.length} 块`);
    process.exit(1);
  }
  const ok = c.locator_kind === 'absence' ? result.verified === null && /scope 合法/.test(result.reason) : result.verified === 1;
  recheck.push(`${c.id.slice(0, 8)} ${c.locator_kind} verified=${locator.kind === 'absence' ? 'null' : result.verified} ${ok ? 'OK' : '!! ' + result.reason}`);

  // 新 id 由原 id 派生（见 deriveId 的说明：claims.id 是全局主键，不能与改后稿共用）。
  // 注意 c.id 这里还是**原版**的 id —— 派生要在读到它之后、写进 out 之前完成。
  const revisedId = deriveId(c.id);
  // originId 的规则：
  //   · 沿用的条目 → 指向原版那条（fixture 生成脚本靠它找回）
  //   · 新增的条目 → 指向**它自己**（原版里没有对应，指别人的就是撒谎）
  // 判据：它的 id 在原版种子里能不能找到。
  const isNew = !seed.claims.some((x) => x.id === c.id);

  out.push({
    id: revisedId,
    /**
     * originId 的规则：
     *   · 沿用的条目 → 原版那条的 id（fixture 生成脚本靠它找回）
     *   · 新增的条目 → **它自己**（原版里没有对应，指别人的就是撒谎）
     */
    originId: isNew ? revisedId : c.id,
    /** 是否为本轮新增（不是从原版沿用）——便于诊断脚本与测试区分 */
    isNew,
    type: c.type,
    text: c.text,
    block_idx: locator.blockIdx,
    page: locator.page,
    section: locator.section,
    quote: locator.quote,
    locator_kind: locator.kind,
    scope: locator.scope ?? null,
    verified: result.verified,
    risk: c.risk,
    dimension: c.dimension,
  });
}

// 早退守卫：新 id 不得与原版种子重复（这是上面那个 UNIQUE 约束坑的直接检测）
{
  const prevIds = new Set(seed.claims.map((x) => x.id));
  const dup = out.filter((c) => prevIds.has(c.id));
  if (dup.length > 0) {
    console.error(
      `[revised-seed] ${dup.length} 条 claim id 与原版种子重复（${dup.map((c) => c.id.slice(0, 8)).join(', ')}）——\n` +
        '  claims.id 是 claims 表的全局主键，两份材料共用 id 会让 npm run demo 撞 UNIQUE 约束并整笔回滚。',
    );
    process.exit(1);
  }
}

// ── 维度分布校验：席位序必须与原版同序（R3）─────────────────────────────────
const dimTotals = {};
for (const c of out) dimTotals[c.dimension] = (dimTotals[c.dimension] ?? 0) + 1;
const srcDimTotals = {};
for (const c of seed.claims) srcDimTotals[c.dimension] = (srcDimTotals[c.dimension] ?? 0) + 1;

const dimOrder = (t) =>
  Object.entries(t)
    .sort((a, b) => b[1] - a[1] || ['logic', 'evidence', 'depth', 'expression'].indexOf(a[0]) - ['logic', 'evidence', 'depth', 'expression'].indexOf(b[0]))
    .map(([d]) => d)
    .join('>');

const seatSame = dimOrder(dimTotals) === dimOrder(srcDimTotals);

const revised = {
  notes:
    'MOCK 第二份内置样例（改后稿）的种子。doc id 与 claim id 全部固定，' +
    'verified/quote/section 由 lib/locator.ts 对着改后 blocks 实跑机检得出，不是手写。' +
    '由 scripts/make-revised-seed.mjs 生成，勿手改。',
  doc: {
    ...seed.doc,
    id: REVISED_DOC_ID,
    name: REVISED_NAME,
    path: `${REVISED_DOC_ID}.docx`,
    pages: blocksDoc.pages ?? null,
    chars: blocksDoc.chars,
    mode: blocksDoc.mode,
    density: blocksDoc.density,
    content_hash: sha256,
  },
  blocks: blocks.map((b, i) => ({
    id: `${REVISED_DOC_ID}_${b.idx}`,
    idx: b.idx,
    page: b.page,
    section: b.section,
    text: b.text,
    char_len: b.text.length,
  })),
  claims: out,
};

fs.writeFileSync(OUT, JSON.stringify(revised, null, 2) + '\n');

// ── 报告 ────────────────────────────────────────────────────────────────────
const scoredOf = (rows) => rows.filter((c) => c.locator_kind === 'absence' || c.verified === 1).length;
console.log(`[revised-seed] doc.id=${REVISED_DOC_ID}`);
console.log(`[revised-seed] sha256=${sha256}`);
console.log(`[revised-seed] blocks=${blocks.length} claims=${out.length}（原 ${seed.claims.length}，删 1 加 1）`);
console.log(`[revised-seed] 已核验/待核验 = ${scoredOf(out)} / ${out.length - scoredOf(out)}`);
console.log(`[revised-seed] 维度分布 原 ${JSON.stringify(srcDimTotals)} → 改后 ${JSON.stringify(dimTotals)}`);
console.log(`[revised-seed] 席位序是否同序：${seatSame ? 'YES ✓' : 'NO ✗（会漂移，必须调补丁表）'}`);
console.log('[revised-seed] 逐条机检：');
for (const line of recheck) console.log(`  ${line}`);
console.log(`[revised-seed] → ${OUT}`);

if (!seatSame) {
  console.error('\n[revised-seed] 席位序漂移，停止。改后稿的维度条数必须与原版同序，否则评委按下标对齐会错位。');
  process.exit(1);
}
if (recheck.some((l) => l.includes('!!'))) {
  console.error('\n[revised-seed] 有机检未通过的条目，停止。未通过的 quote 不会进风险分，演示会变成"改完风险没降"。');
  process.exit(1);
}
