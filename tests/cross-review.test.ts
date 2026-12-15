import assert from 'node:assert/strict';
import test from 'node:test';
import { checkedPairs, excerpts } from '../lib/cross-review.ts';
import { EvaluateOut, ReportOut } from '../lib/schemas.ts';

test('跨段证据必须分别命中指定段，反序重复、错位和伪造引用不进入结果', () => {
  const a = { idx: 2, quote: '最初纳入一百名受访者' };
  const b = { idx: 27, quote: '汇总数据仅涉及八十人' };
  const blocks = [a,b].map(x => ({ idx: x.idx, page: null, section: null, text: x.quote + '。' }));
  const pair = { a, b, issue: '需交代排除的样本', type: 'method' as const, topic: 'population' as const };
  const pairs = checkedPairs(blocks, { conflicts: [
    { ...pair, b: { ...b, quote: '所有受访者均有记录' } },
    { ...pair, a: { ...a, idx: 27 } },
    { ...pair, b: { ...b, idx: 9 } }, pair, { ...pair, a: b, b: a },
  ] });
  assert.deepEqual(pairs, [pair]);
});

test('判分保留合规引文，唯一依据过长时仍拒绝评分', () => {
  const long = { kind: 'quote', block_idx: 3, quote: '原文'.repeat(32) };
  const valid = { ...long, quote: '每次服务的总时间按秒计算' };
  const single = { score: 2, gaps: [], locators: [long], followup: null };
  assert.equal(EvaluateOut.safeParse(single).success, false);
  assert.deepEqual(EvaluateOut.parse({ ...single, locators: [long, valid] }).locators, [valid]);
});

test('长句切片保留编号、原始空格和跨分界的数值', () => {
  const text = '测'.repeat(46) + '从 100 到 200 条记录' + '试'.repeat(70);
  const pieces = excerpts([{ idx: 82, text, page: null, section: null }]);
  assert.ok(pieces.every(p => p.idx === 82 && text.includes(p.quote) && p.quote.length <= 60));
  assert.ok(pieces.some(p => p.quote.includes('100 到 200')));
});

test('报告混合长短引文保留合规出处，全部超长仍拒绝', () => {
  const long = { block_idx: 2, quote: '太长'.repeat(32) };
  const valid = { block_idx: 1, quote: '提交次数按学生编号统计' };
  const parse = (locators: typeof valid[]) => ReportOut.safeParse({
    material_risk: [{ dimension: 'logic', comment: '记录不是独立样本', locators }],
    performance: [], high_risk: [], advice: '用正确的抽样单位重新评估误差。',
  });
  assert.equal(parse([long]).success, false);
  const r = parse([valid, long]);
  assert.ok(r.success);
  assert.equal(r.data.material_risk[0].locators.length, 1);
});
