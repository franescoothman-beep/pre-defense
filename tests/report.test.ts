import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateMaterialRisk,
  computeDelta,
  coverageOf,
  actionabilityOf,
  normalizePerformance,
  DIMENSIONS,
  deltaFor,
  pickPriorityReview,
} from '../lib/report.ts';
import { overallOfCells as overallRisk } from '../lib/report.ts';
import { absenceScopeIsValid, verifyAbsence } from '../lib/locator.ts';

const claims = [
  { id: 'c1', dimension: 'evidence', risk: 5, verified: 1, locator_kind: 'quote' },
  { id: 'c2', dimension: 'evidence', risk: 3, verified: 0, locator_kind: 'quote' },
  { id: 'c3', dimension: 'depth', risk: 4, verified: null, locator_kind: 'absence', scopeValid: true },
];

test('aggregateMaterialRisk：由 claims 聚合，未覆盖维度返回 null', () => {
  const cells = aggregateMaterialRisk(claims);
  assert.equal(cells.length, 4);
  const ev = cells.find((c) => c.dimension === 'evidence')!;
  // 【2026-12-13 v2a 口径变更，这里是**预期变更**，不是修到绿】
  // 旧断言：c1 w=1、c2 w=0.5，den=1.5 → 1.25/1.5 → 83。
  // 新口径：c2 的 verified=0，不进分子分母；只剩 c1（risk 5 → 满分）→ 100。
  // 旧口径的 0.5 权重会被 num/den 同时约掉，所以单条未核验 quote 也能算出 100 —— 那才是缺陷。
  assert.equal(ev.risk_score, 100);
  assert.equal(ev.claims, 2, 'claims 仍是全量条数，不随计分口径缩水');
  assert.equal(ev.scored, 1, '只有 c1 进了分子分母');
  assert.equal(ev.pending, 1, 'c2 待核验，留在 pending 里可见');

  const logic = cells.find((c) => c.dimension === 'logic')!;
  assert.equal(logic.risk_score, null, '该维无 claim 时必须为 null，不得补 0 或均值');
  assert.equal(logic.claims, 0);
});

test('aggregateMaterialRisk：同一批 claims 永远算出同一个分（可复算）', () => {
  const a = aggregateMaterialRisk(claims);
  const b = aggregateMaterialRisk([...claims].reverse());
  assert.deepEqual(a.map((x) => x.risk_score), b.map((x) => x.risk_score));
});

test('computeDelta：drill 只比 performance，risk 恒空（不产出 −0）', () => {
  const risk = aggregateMaterialRisk(claims);
  const prevPerf = normalizePerformance([{ dimension: 'evidence', score: 54 }]);
  const nowPerf = normalizePerformance([{ dimension: 'evidence', score: 72 }]);
  const d = computeDelta('drill', risk, risk, prevPerf, nowPerf);
  assert.equal(d.risk.length, 0, 'drill 绝不产出 risk 分差（否则永远是 −0）');
  assert.equal(d.perf.length, 1);
  assert.equal(d.perf[0].dimension, 'evidence');
  assert.equal(d.perf[0].prev, 54);
  assert.equal(d.perf[0].now, 72);
  assert.equal(d.perf[0].dir, 1, '上升=改善');
});

test('computeDelta：revise 只比 risk，perf 恒空', () => {
  const prev = aggregateMaterialRisk([{ id: 'a', dimension: 'evidence', risk: 5, verified: 1, locator_kind: 'quote' }]); // 100
  const now = aggregateMaterialRisk([{ id: 'b', dimension: 'evidence', risk: 3, verified: 1, locator_kind: 'quote' }]); // 50
  const d = computeDelta('revise', prev, now, null, null);
  assert.equal(d.perf.length, 0);
  assert.equal(d.risk.length, 1);
  assert.equal(d.risk[0].prev, 100);
  assert.equal(d.risk[0].now, 50);
  assert.equal(d.risk[0].dir, -1, 'risk 下降=改善');
  assert.equal(d.risk[0].source, 'doc_diff');
});

test('computeDelta：任一侧缺失的维度不产出条目', () => {
  const prev = aggregateMaterialRisk(claims);
  const now = aggregateMaterialRisk([{ id: 'x', dimension: 'depth', risk: 2, verified: 1, locator_kind: 'quote' }]);
  const d = computeDelta('revise', prev, now, null, null);
  // evidence 在 now 里为 null → 不产出；depth 在 prev 里是 75（absence 0.8 权重）→ 产出
  //
  // 【为什么必须先断言长度】这条测试原本只写 `d.risk.every(...)`：
  // 一旦某次口径变更让 d.risk 变成空数组，`every` 对空数组恒真，断言会静默通过，
  // 从此再也拦不住任何回归。空数组恒真是本轮评审点名的最危险失效形态。
  // prev 的 depth = 75（risk 4 的 absence），now 的 depth = 25（risk 2 的已核验 quote）→ 恰一条分差
  assert.equal(d.risk.length, 1, `应恰好一条，实际：${JSON.stringify(d.risk)}`);
  assert.ok(d.risk.every((x) => x.prev !== null && x.now !== null));
});

test('normalizePerformance：缺维补 null 而不是平均值', () => {
  const p = normalizePerformance([{ dimension: 'logic', score: 80 }]);
  assert.equal(p.length, 4);
  assert.equal(p.find((x) => x.dimension === 'logic')!.score, 80);
  assert.equal(p.find((x) => x.dimension === 'evidence')!.score, null);
});

test('coverageOf：给出覆盖度文案', () => {
  const risk = aggregateMaterialRisk(claims);
  const perf = normalizePerformance([{ dimension: 'logic', score: 70 }, { dimension: 'evidence', score: 60 }]);
  const c = coverageOf(risk, perf);
  assert.equal(c.risk.covered, 2);
  assert.equal(c.perf.covered, 2);
  assert.ok(c.note.includes('2/4'));
});

test('coverageOf：传了轮数就把轮数写进文案（quick 档缺口要读成档位原因，不是漏做）', () => {
  const risk = aggregateMaterialRisk(claims);
  const perf = normalizePerformance([{ dimension: 'logic', score: 70 }]);
  const c = coverageOf(risk, perf, { rounds: 5 });
  assert.ok(c.note.includes('本场 5 轮'), `文案应含轮数，实际：${c.note}`);
  assert.ok(c.note.includes(`/${DIMENSIONS.length} 维`), `文案应含覆盖分母，实际：${c.note}`);
  // 没传轮数时不编造轮数（纯函数层不替调用方假设）
  assert.ok(!coverageOf(risk, perf).note.includes('轮'));
});

test('actionabilityOf：「该写没写」占比', () => {
  const a = actionabilityOf(claims);
  assert.equal(a.total, 3);
  assert.equal(a.absence, 1);
  assert.ok(Math.abs(a.ratio - 1 / 3) < 1e-9);
});

test('维度定义完整（报表与看板依赖顺序）', () => {
  assert.deepEqual(DIMENSIONS, ['logic', 'evidence', 'depth', 'expression']);
});

// ─────────────────────────────────────────────────────────────────────────────
// v2a 计分口径（2026-12-13）：未核验 quote 不进分子分母
// 这六条钉住的是"口径"本身，不是某个函数的返回值形状——
// 它们存在的理由，是旧口径下**单条未核验 quote 能算出 100 分**这个真缺陷没有测试覆盖。
// ─────────────────────────────────────────────────────────────────────────────

const only = (cells: ReturnType<typeof aggregateMaterialRisk>, d: string) =>
  cells.find((c) => c.dimension === d)!;

test('T1：单条未核验 quote → 该维 null，不是 100', () => {
  const cells = aggregateMaterialRisk([
    { id: 'a', dimension: 'evidence', risk: 5, verified: 0, locator_kind: 'quote' },
  ]);
  const ev = only(cells, 'evidence');
  assert.equal(ev.risk_score, null, '一条都没计分时不许出分，尤其不许是 100');
  assert.equal(ev.scored, 0);
  assert.equal(ev.pending, 1);
  assert.equal(ev.claims, 1);
});

test('T2：已核验与未核验混合 → 未核验不进分母', () => {
  const cells = aggregateMaterialRisk([
    { id: 'a', dimension: 'evidence', risk: 5, verified: 1, locator_kind: 'quote' },
    { id: 'b', dimension: 'evidence', risk: 1, verified: 0, locator_kind: 'quote' },
  ]);
  const ev = only(cells, 'evidence');
  // 若未核验那条仍以任何权重参与，risk=1 会把它拉低到 50 以下；只算第一条才是 100
  assert.equal(ev.risk_score, 100);
  assert.equal(ev.scored, 1);
  assert.equal(ev.pending, 1);
});

test('T3：全是未核验 → 四维全 null，overall 也 null（不是 0）', () => {
  const cells = aggregateMaterialRisk([
    { id: 'a', dimension: 'evidence', risk: 5, verified: 0, locator_kind: 'quote' },
    { id: 'b', dimension: 'logic', risk: 4, verified: 0, locator_kind: 'quote' },
    { id: 'c', dimension: 'depth', risk: 3, verified: 0, locator_kind: 'quote' },
  ]);
  assert.ok(cells.every((c) => c.risk_score === null), '一条都没计分就不该有分');
  assert.equal(overallRisk(cells), null, '全场也不许把"未覆盖"摊成 0 分');
});

test('T4：absence 仍按 0.8 权重计分（v2a，不是 v2b）', () => {
  const cells = aggregateMaterialRisk([
    { id: 'a', dimension: 'evidence', risk: 5, verified: null, locator_kind: 'absence', scopeValid: true },
  ]);
  const ev = only(cells, 'evidence');
  // 【口径边界，必须钉死在测试里】04-口径裁定选的是 v2a：未核验 **quote** 不计分，
  // 但 absence（该写没写）仍以 0.8 权重计入。若哪天这里变成 null，说明有人顺手改成了 v2b，
  // 那会让"该写没写"这个产品卖点失去风险分支撑——demo 总分也会从 75 掉到 73。
  assert.equal(ev.risk_score, 100, 'absence 仍计分：单条 risk=5 的缺失类 = 100');
  assert.equal(ev.absence, 1, 'absence 必须留在结果里：它是"该写没写"这个卖点的唯一来源');
  assert.equal(ev.scored, 1, 'absence 进分母，所以 scored 记 1');
  assert.equal(ev.pending, 0);
});

test('T5：absence 与已核验 quote 同维 → 按 1.0 / 0.8 加权', () => {
  const cells = aggregateMaterialRisk([
    { id: 'a', dimension: 'evidence', risk: 5, verified: 1, locator_kind: 'quote' },
    { id: 'b', dimension: 'evidence', risk: 1, verified: null, locator_kind: 'absence', scopeValid: true },
  ]);
  const ev = only(cells, 'evidence');
  // quote: w=1.0, r=1 → 1.0 ; absence: w=0.8, r=0 → 0 ; num=1.0, den=1.8 → 55.6 → 56
  assert.equal(ev.risk_score, 56, 'absence 的 0.8 权重必须真的参与，不能只剩 quote 的 100');
  assert.equal(ev.absence, 1);
  assert.equal(ev.scored, 2);
  assert.equal(ev.pending, 0);
});

test('T6：不变式 scored + pending === claims（逐格成立）', () => {
  const mixed = [
    { id: 'a', dimension: 'logic', risk: 5, verified: 1, locator_kind: 'quote' },
    { id: 'b', dimension: 'logic', risk: 3, verified: 0, locator_kind: 'quote' },
    { id: 'c', dimension: 'evidence', risk: 2, verified: 1, locator_kind: 'quote' },
    { id: 'd', dimension: 'evidence', risk: 4, verified: null, locator_kind: 'absence', scopeValid: true },
    { id: 'e', dimension: 'depth', risk: 1, verified: 0, locator_kind: 'quote' },
    { id: 'f', dimension: 'expression', risk: 5, verified: 1, locator_kind: 'quote' },
  ];
  for (const c of aggregateMaterialRisk(mixed)) {
    assert.equal((c.scored ?? 0) + (c.pending ?? 0), c.claims, `${c.dimension} 维不满足 scored+pending=claims`);
  }
});

test('T6b：overallOfCells 只按 scored 加权（v2a），旧报告缺 scored 时退回 claims', () => {
  // 两维：logic 100 分但只 1 条计分；evidence 50 分但 3 条计分
  // 按 scored 加权 → (100*1 + 50*3) / 4 = 62.5 → 63；按 claims 加权会得到不同的数
  const v2 = [
    { dimension: 'logic' as const, risk_score: 100, claims: 1, absence: 0, scored: 1, pending: 0 },
    { dimension: 'evidence' as const, risk_score: 50, claims: 5, absence: 2, scored: 3, pending: 2 },
  ];
  assert.equal(overallRisk(v2), 63);
  // 旧报告（v1 口径）没有 scored：退回 claims，读数与改动前完全一致
  const v1 = [
    { dimension: 'logic' as const, risk_score: 100, claims: 1, absence: 0 },
    { dimension: 'evidence' as const, risk_score: 50, claims: 5, absence: 2 },
  ];
  assert.equal(overallRisk(v1), 58, 'v1 旧报告不许因为改口径而被重算成另一个数');
});

test('T6c：deltaFor 遇到 v1 前测 + v2a 后测 → 清空 risk 并标 caliberMismatch', () => {
  const prevReport = {
    material_risk: JSON.stringify([
      { dimension: 'evidence', risk_score: 82, claims: 7, absence: 0 },
    ]),
    performance: JSON.stringify([]),
  };
  const nowRisk = aggregateMaterialRisk([
    { id: 'a', dimension: 'evidence', risk: 4, verified: 1, locator_kind: 'quote' },
  ]);
  const d = deltaFor({ kind: 'revise', prevReport, nowRisk, nowPerf: [] });
  assert.ok(d, '对比本身要存在，claims 增删仍然可信');
  assert.equal(d!.risk.length, 0, '跨口径不许给分差');
  assert.equal(d!.caliberMismatch, true);
});

// ─────────────────────────────────────────────────────────────────────────────
// S3 · 优先复核选条（C3/C4/C7/C8）
// 这组钉住的是"首屏推给你的那一条，凭什么值得你先看"。
// 最危险的错误是把一条未核验的条目当成已证实结论推到最前面。
// ─────────────────────────────────────────────────────────────────────────────

const h = (claimId: string, risk: number, verified: 0 | 1 | null | undefined, suggestion = '') => ({
  claimId,
  risk,
  verified,
  suggestion,
});

test('S3-T1：有已核验条目时优先选已核验（哪怕它风险不是最高）', () => {
  const r = pickPriorityReview([h('a', 5, null), h('b', 5, 1), h('c', 3, 1)]);
  assert.equal(r.basis, 'verified');
  assert.equal(r.pick?.claimId, 'b');
  assert.equal(r.pick?.risk, 5);
  assert.equal(r.verifiedScored, 2, 'b 与 c 都已核验');
  assert.equal(r.pending, 1, 'a 是 absence/未核验');
});

test('S3-T2：一条都没核验 → basis=pending，且只取风险最高的那条', () => {
  const r = pickPriorityReview([h('a', 4, null), h('b', 5, 0), h('c', 3, 0)]);
  // 【这条最重要】不许把未核验条目说成"已证实"；UI 要据此改口为"先核实这条是否成立"
  assert.equal(r.basis, 'pending');
  assert.equal(r.pick?.claimId, 'b', 'pending 态取 risk 最高者');
  assert.equal(r.verifiedScored, 0);
  assert.equal(r.pending, 3);
});

test('S3-T3：旧报告缺 verified 字段 → 退化为 pending 且不抛错（C7）', () => {
  const r = pickPriorityReview([h('a', 5, undefined), h('b', 4, undefined)]);
  assert.equal(r.basis, 'pending', '缺字段不许当成已核验');
  assert.equal(r.pick?.claimId, 'a');
});

test('S3-T4：同 risk 同 verified 时定序稳定（两次调用同一条）', () => {
  const input = [h('zzz', 5, 1, ''), h('aaa', 5, 1, ''), h('mmm', 5, 1, '')];
  const a = pickPriorityReview(input);
  const b = pickPriorityReview([...input].reverse());
  assert.equal(a.pick?.claimId, b.pick?.claimId, '顺序不同也必须选出同一条');
  assert.equal(a.pick?.claimId, 'aaa', 'claimId asc 兜底');

  // suggestion 非空优先于 claimId：有建议的那条更能直接行动
  const withSug = pickPriorityReview([h('aaa', 5, 1, ''), h('zzz', 5, 1, '去补对照组')]);
  assert.equal(withSug.pick?.claimId, 'zzz', '有建议的优先，即使 claimId 更大');
});

test('S3-T5：空数组 → 三态之 none，不造一条出来（C8）', () => {
  assert.deepEqual(pickPriorityReview([]), {
    pick: null,
    basis: 'none',
    verifiedScored: 0,
    pending: 0,
    alternates: [],
  });
});

test('S3-T6：alternates 上界 2（首屏高度预算，C5）', () => {
  const many = Array.from({ length: 8 }, (_, i) => h(`c${i}`, 5 - i * 0.1, 1 as const));
  const r = pickPriorityReview(many);
  assert.equal(r.verifiedScored, 8);
  assert.ok(r.alternates.length <= 2, `alternates 最多 2 条，实际 ${r.alternates.length}`);
});


test('无效的缺失范围保留为待核验，不能以风险 5 生成满分', () => {
  const blocks = [{ idx: 0, page: 1, section: '1. 方法', text: '原文' }];
  const result = verifyAbsence(blocks, '§999 不存在的章节', 0);
  const evidence = only(aggregateMaterialRisk([{
    id: 'missing-scope', dimension: 'evidence', risk: 5,
    locator_kind: 'absence', verified: result.verified, scopeValid: result.reason === 'scope 合法',
  }]), 'evidence');
  assert.equal(evidence.risk_score, null);
  assert.equal(evidence.scored, 0);
  assert.equal(evidence.pending, 1);
  assert.equal(evidence.absence, 1);
});

test('混合范围中的真实章节不能掩盖虚构章节，缺失校验结果也不计分', () => {
  const blocks = [{ idx: 0, page: 1, section: '1. 方法', text: '原文' }];
  const valid = absenceScopeIsValid(blocks, '§1. 方法、§999', 0);
  assert.equal(valid, false);
  const row = { id: 'a', dimension: 'logic', risk: 5, verified: null, locator_kind: 'absence' };
  const cells = aggregateMaterialRisk([row, { ...row, id: 'b', scopeValid: valid }]);
  assert.equal(only(cells, 'logic').pending, 2);
  assert.equal(overallRisk(cells), null);
});

test('旧 v2 记录有 scored 也不能与 v3 比风险分差', () => {
  const nowRisk = aggregateMaterialRisk(claims);
  const previous = nowRisk.map(({ caliber, ...cell }) => ({ ...cell, risk_score: 0 }));
  const delta = deltaFor({ kind: 'revise', nowRisk, nowPerf: [],
    prevReport: { material_risk: JSON.stringify(previous), performance: '[]' } });
  assert.equal(delta?.caliberMismatch, true);
  assert.deepEqual(delta?.risk, []);
});
