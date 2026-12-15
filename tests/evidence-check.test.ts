import assert from 'node:assert/strict';
import test from 'node:test';
import { checkExperiment, checkCategories } from '../lib/evidence-check.ts';
import { checkedPairs } from '../lib/cross-review.ts';

test('未记载的定量对照需补证，计划、原文已记载和低分回答不被误改', () => {
  const claim = '我们对比了ALPHA和BETA。准确率为91%。';
  const grade = { score: 5, gaps: [] };
  const source = 'ALPHA准确率为91%。';
  const result = checkExperiment(claim, source, grade);
  assert.equal(result.score, 3);
  assert.match(result.gaps[0], /BETA/);
  assert.equal(checkExperiment(claim, source, { score: 1, gaps: [] }).score, 1);
  assert.equal(checkExperiment(claim, claim, grade), grade);
  assert.equal(checkExperiment('如果' + claim, source, grade), grade);
});

test('类别断言缺证只替换对应句，保留等价数字、提问和假设', () => {
  const s = '测试集只含两类输入。';
  assert.equal(checkCategories(s, '2类输入'), s);
  assert.equal(checkCategories('是否只含两类输入？', ''), '是否只含两类输入？');
  assert.equal(checkCategories('如果只含两类输入。', ''), '如果只含两类输入。');
  const result = checkCategories(s + '建议扩展。', '三类输入');
  assert.ok(!result.includes('两类') && result.endsWith('建议扩展。'));
});

test('复算一致时拒绝误报，确有数量差异时保留证据', () => {
  const a = { idx: 1, quote: '连续三天每天有100条' };
  const b = { idx: 2, quote: '主表共收录300条记录' };
  const check = (total: number) => {
    const row = { ...b, quote: b.quote.replace('300', String(total)) };
    return checkedPairs([a,row].map(x => ({ idx:x.idx, text:x.quote, page:null, section:null })), {
      conflicts:[{ a, b:row, type:'method', topic:'population',
        issue:'合计为' + total + '条，与每天100条、共3天的口径不一致' }],
    });
  };
  assert.equal(check(300).length, 0);
  assert.equal(check(299).length, 1);
});
