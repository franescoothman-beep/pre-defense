import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { absenceScopeIsValid } from '../lib/locator.ts';
import type { Block } from '../lib/parse.ts';

import {
  aggregateMaterialRisk,
  overallOfCells,
  computeDelta,
  claimDiffOf,
  deltaFor,
  claimKey,
  DIMENSIONS,
  type ClaimRow,
  type ClaimBrief,
} from '../lib/report.ts';

/**
 * 改稿重审（revise）的 delta 与"截断自证"测试（2026-12-13 W4）。
 *
 * 【为什么这一组必须存在，而不是靠手工验收】
 * revise 闭环是 W4 唯一能证明「风险是可下降的」的路径，
 * 它最容易坏在三个地方，而且**每一个都不报错**：
 *   ① 改后稿的 quote 没通过机检 → 那些条目不进风险分 → 风险分可能不降反升；
 *   ② computeDelta 对 `diff === 0` 的维度直接丢弃 → 页面上"逻辑维没变"看起来像"数据缺失"；
 *   ③ claimDiff 的数组被 slice(0,5) → 页面写「改了 5 条」而其实是 7 条。
 * 所以这组测试把"零 Key 能走通"变成可断言的事实，而不是等着演示当天点一遍。
 */

const seed0 = JSON.parse(fs.readFileSync('scripts/seed-demo-data.json', 'utf8'));
const seed1 = JSON.parse(fs.readFileSync('scripts/seed-demo-data.revised.json', 'utf8'));

const toRows = (seed: { blocks: Block[]; claims: Array<Record<string, unknown>> }): ClaimRow[] =>
  seed.claims.map((c) => ({
    id: String(c.id),
    dimension: String(c.dimension),
    risk: Number(c.risk),
    verified: c.verified as number | null,
    locator_kind: String(c.locator_kind),
    scopeValid: c.locator_kind === 'absence'
      ? absenceScopeIsValid(seed.blocks, typeof c.scope === 'string' ? c.scope : null, Number(c.block_idx))
      : undefined,
  }));

const toBrief = (seed: { claims: Array<Record<string, unknown>> }): ClaimBrief[] =>
  seed.claims.map((c) => ({
    id: String(c.id),
    type: String(c.type),
    dimension: String(c.dimension),
    risk: Number(c.risk),
    text: String(c.text),
    quote: String(c.quote ?? ''),
    locator_kind: String(c.locator_kind),
  }));

// ── 改后稿的机检完整性 ──────────────────────────────────────────────────────

test('改后稿：每条 quote 都 verified=1、absence 的 verified 恒为 null', () => {
  // 只要有一条 quote 未核验，它就不进风险分的分子分母（v2a 口径），
  // 演示会变成"改完材料风险没降"——这是最没有说服力的一种失败。
  for (const c of seed1.claims) {
    if (c.locator_kind === 'absence') {
      assert.equal(c.verified, null, `absence 的 verified 必须是 null（${c.id.slice(0, 8)}）`);
    } else {
      assert.equal(c.verified, 1, `改后稿的 quote 必须逐字命中（${c.id.slice(0, 8)}：${c.text}）`);
    }
  }
});

test('改后稿：claim id 全部固定（不得是运行期 randomUUID 生成的）', () => {
  // 这是 R2 的根：id 不固定 → personas 的 opening 锚点落空 → 建会话 502 E_NO_ANCHOR，
  // 且"重抽一次又会偶发成功"，是这类 bug 里最难查的一种。
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  for (const c of seed1.claims) {
    assert.ok(uuidRe.test(c.id), `claim id 必须是固定 UUID 字面量：${c.id}`);
  }
  assert.ok(seed1.doc.id, 'doc id 必须固定写在种子文件里');
  assert.ok(uuidRe.test(String(seed1.doc.id)), 'doc id 必须是固定 UUID');
});

test('两份种子之间 claim id 零重叠（claims.id 是全局主键，重叠会让 npm run demo 撞 UNIQUE）', () => {
  // 【实测踩过的坑】第一版让改后稿沿用原版的 claim id ——
  // 结果是 `UNIQUE constraint failed: claims.id`，槽位 1 整笔事务回滚，
  // 改后样例静默没灌进库，日志里只有一句回滚警告。
  // 根因：claims 表是 `id TEXT PRIMARY KEY`（全表主键），不是 (doc_id, id) 复合主键。
  // 现在改后稿的 id 由 sha256('revised:' + 原 id) 派生，这里钉住"零重叠"这条不变式。
  const ids0 = new Set(seed0.claims.map((c) => c.id));
  const dup = seed1.claims.map((c) => c.id).filter((id) => ids0.has(id));
  assert.deepEqual(dup, [], `两份种子共用了 ${dup.length} 个 claim id：${dup.map((d) => d.slice(0, 8)).join(', ')}`);
  assert.notEqual(seed1.doc.id, seed0.doc.id, '两份样例必须是两个不同的 doc（documents.id 同样是主键）');
});

test('改后稿：每条都带 originId，且指向原版里真实存在的那条', () => {
  // originId 是 fixture 生成脚本找回对应条目的唯一依据
  //（改后稿的 id 是 sha256 派生的，不可能手抄，也不该手抄）。
  const ids0 = new Set(seed0.claims.map((c) => c.id));
  for (const c of seed1.claims as Array<{ id: string; originId?: string; isNew?: boolean }>) {
    assert.ok(c.originId, `改后稿的条目缺 originId：${c.id.slice(0, 8)}`);
    if (c.isNew) {
      // 新增条目：原版里没有对应，originId 必须指向它自己
      assert.equal(c.originId, c.id, `新增条目 ${c.id.slice(0, 8)} 的 originId 应指向自己`);
    } else {
      assert.ok(ids0.has(String(c.originId)), `originId ${String(c.originId).slice(0, 8)} 在原版种子里不存在`);
    }
  }
  // 必须恰好有 1 条新增（"改稿会带出新问题"这一面不能缺）
  const news = (seed1.claims as Array<{ isNew?: boolean }>).filter((c) => c.isNew);
  assert.equal(news.length, 1, `新增条目应为 1 条，实得 ${news.length}`);
});

test('改后稿：维度分布与原版同序（否则席位按下标对齐会错位）', () => {
  // planSeats 按维度条数降序排席位；分布一变，席位序就变，
  // 「第 i 位评委 ↔ 第 i 席」按下标对齐立刻错位（2026-11-15 只剩 1 位评委那场事故）。
  const count = (seed: { claims: Array<Record<string, unknown>> }) => {
    const m = new Map<string, number>();
    for (const c of seed.claims) m.set(String(c.dimension), (m.get(String(c.dimension)) ?? 0) + 1);
    return m;
  };
  const order = (m: Map<string, number>) =>
    [...m.entries()]
      .sort((a, b) => b[1] - a[1] || DIMENSIONS.indexOf(a[0] as never) - DIMENSIONS.indexOf(b[0] as never))
      .map(([d]) => d)
      .join('>');

  assert.equal(
    order(count(seed1)),
    order(count(seed0)),
    '改后稿的维度分布必须与原版同序，否则席位顺序漂移',
  );
});

// ── delta：改后风险确实下降，且只因该变的维度变 ─────────────────────────────

test('revise delta：只比 risk，且 evidence / depth 下降、logic 因 diff=0 被丢弃', () => {
  const prev = aggregateMaterialRisk(toRows(seed0));
  const now = aggregateMaterialRisk(toRows(seed1));
  const delta = computeDelta('revise', prev, now, null, null);

  assert.ok(delta.risk.length >= 2, `至少要有一维真的变了（实得 ${delta.risk.length}）`);
  for (const r of delta.risk) {
    assert.ok(r.now < r.prev, `${r.dimension} 应当下降（${r.prev} → ${r.now}）`);
    assert.equal(r.dir, -1);
    assert.equal(r.source, 'doc_diff');
  }

  const dims = delta.risk.map((r) => r.dimension).sort();
  assert.deepEqual(dims, ['depth', 'evidence'], '改后稿只动了 evidence 与 depth 两维');

  // logic 维一条都没改（4 条全是 risk 4）→ computeDelta 的 diff===0 分支被真实触发，
  // 这一行正是"分数没变就不显示"这条逻辑活着的证据，不是数据缺失。
  assert.ok(!dims.includes('logic'), 'logic 维数字未变，不应出现在 delta.risk 里');
});

test('revise delta：expression 为 null 的维度被丢弃（不是当 0 分参与）', () => {
  const prev = aggregateMaterialRisk(toRows(seed0));
  const now = aggregateMaterialRisk(toRows(seed1));
  assert.equal(prev.find((c) => c.dimension === 'expression')?.risk_score, null);
  assert.equal(now.find((c) => c.dimension === 'expression')?.risk_score, null);
  const delta = computeDelta('revise', prev, now, null, null);
  assert.ok(!delta.risk.some((r) => r.dimension === 'expression'), 'null 维度不能进分差');
});

test('deltaFor：prevOverall / nowOverall 与 overallOfCells 手算一致（前端不许重算）', () => {
  // 四要素的①②两个总览必须由后端算好落库。
  // 若让 DeltaBlock 在页面里再算一遍，就会有两套口径 ——
  // 一处改了权重，同屏两个数字就互相矛盾。
  const prevCells = aggregateMaterialRisk(toRows(seed0));
  const nowCells = aggregateMaterialRisk(toRows(seed1));

  const delta = deltaFor({
    kind: 'revise',
    prevReport: { material_risk: prevCells, performance: [] },
    nowRisk: nowCells,
    nowPerf: [],
    prevClaims: toBrief(seed0),
    nowClaims: toBrief(seed1),
  });

  assert.ok(delta, 'deltaFor 应当返回结果');
  assert.equal(delta.prevOverall, overallOfCells(prevCells), 'prevOverall 必须等于 overallOfCells(prevCells)');
  assert.equal(delta.nowOverall, overallOfCells(nowCells), 'nowOverall 必须等于 overallOfCells(nowCells)');
  assert.ok(typeof delta.prevOverall === 'number' && typeof delta.nowOverall === 'number');
  assert.ok(delta.nowOverall! < delta.prevOverall!, '改后总分确实更低');
});

test('deltaFor：comparable 与 changed 两个数都要给（只给 changed 会误说"不可比"）', () => {
  const prevCells = aggregateMaterialRisk(toRows(seed0));
  const nowCells = aggregateMaterialRisk(toRows(seed1));
  const delta = deltaFor({
    kind: 'revise',
    prevReport: { material_risk: prevCells, performance: [] },
    nowRisk: nowCells,
    nowPerf: [],
  });
  assert.ok(delta);
  // 两侧都有有效分数的维度：logic / evidence / depth 三维（expression 两侧都是 null）
  assert.equal(delta.comparable, 3, '可比较维度必须是"两侧都有分数"的交集');
  assert.equal(delta.changed, delta.risk.length, 'changed 必须严格等于实际变了的维度数');
  assert.ok(delta.changed! < delta.comparable!, '这一场正好演示"可比 3 维、只变了 2 维"');
});

// ── claimDiff：截断自证 ─────────────────────────────────────────────────────

test('claimDiff：7 条风险下调时，riskDown 只列 5 条但 riskDownTotal = 7', () => {
  // 改后稿实测就是 7 条风险下调 —— 而旧页面直接写 `claims.riskDown.length`，
  // 会说成"风险下调 5 条"。少报不是少一行排版，是**陈述了错误的数字**。
  const diff = claimDiffOf(toBrief(seed0), toBrief(seed1));
  assert.equal(diff.riskDown.length, 5, '数组按 maxItems=5 截断');
  assert.equal(diff.riskDownTotal, 7, '真实总数必须是 7，页面要写「共 7 条 · 只列前 5 条」');
  assert.ok(diff.riskDownTotal! > diff.riskDown.length, '两个数不相等正是"必须自证截断"的场景');
});

test('claimDiff：added / removed 各 1 条，且 removedTotal/addedTotal 与数组长度一致', () => {
  const diff = claimDiffOf(toBrief(seed0), toBrief(seed1));
  assert.equal(diff.added.length, 1);
  assert.equal(diff.removed.length, 1);
  assert.equal(diff.addedTotal, 1);
  assert.equal(diff.removedTotal, 1);
  // 这两条正是四要素里「新出现 / 本次未再检出」各有一条可显示的来源
  assert.ok(diff.addedTotal! >= 1, '必须有"新出现"，否则改稿看起来只会变好');
  assert.ok(diff.removedTotal! >= 1, '必须有"本次未再检出"');
});

test('claimDiff：absence 转 quote 被计数（上轮"该写没写"、本轮补上了原文）', () => {
  const diff = claimDiffOf(toBrief(seed0), toBrief(seed1));
  assert.equal(diff.absenceFilled, 1, '235eef4d 由 absence 变为 quote');
  assert.equal(diff.absenceIntroduced, 0, '改后稿没有新增缺失类质疑');
});

test('claimKey 已导出：人工复核表要用同一个归一化键', () => {
  // W4 的 report_reviews.claim_key 就是它。若复核侧自己写一套归一化，
  // 两份代码早晚不一致，表现为"复核结论偶尔丢失"。
  assert.equal(claimKey('评测集与调优集 完全重合，96.8%！'), claimKey('评测集与调优集完全重合 96.8'));
  assert.notEqual(claimKey('甲结论'), claimKey('乙结论'));
  assert.equal(claimKey('   '), '');
});

test('截断自证：maxItems 可调，且 Total 不随它变', () => {
  const small = claimDiffOf(toBrief(seed0), toBrief(seed1), 2);
  assert.equal(small.riskDown.length, 2);
  assert.equal(small.riskDownTotal, 7, '真实总数不能跟着截断参数变');

  const all = claimDiffOf(toBrief(seed0), toBrief(seed1), 99);
  assert.equal(all.riskDown.length, 7);
  assert.equal(all.riskDownTotal, 7);
});
