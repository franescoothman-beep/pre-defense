import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { HISTORY_MODE_LABEL, historyItemsOf } from '../lib/history.ts';

const ROOT = process.cwd();

function riskCells() {
  return JSON.stringify([
    { dimension: 'logic', risk_score: 70, claims: 3, absence: 0, scored: 3, pending: 0, caliber: 'v3-scope-checked' },
    { dimension: 'evidence', risk_score: 90, claims: 5, absence: 1, scored: 5, pending: 0, caliber: 'v3-scope-checked' },
    { dimension: 'depth', risk_score: null, claims: 1, absence: 0, scored: 0, pending: 1, caliber: 'v3-scope-checked' },
    { dimension: 'expression', risk_score: null, claims: 0, absence: 0, scored: 0, pending: 0, caliber: 'v3-scope-checked' },
  ]);
}

function perfRows() {
  return JSON.stringify([{ dimension: 'logic', score: 60 }, { dimension: 'evidence', score: 80 }, { dimension: 'depth', score: null }]);
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    session_id: 's-revise',
    doc_id: 'd-1',
    doc_name: 'sample-paper.revised.docx',
    mode: 'revise',
    state: 'REPORTED',
    started_at: '2026-12-14T14:20:00.000Z',
    ended_at: '2026-12-14T14:26:00.000Z',
    report_id: 's-revise',
    material_risk: riskCells(),
    performance: perfRows(),
    coverage: null,
    high_risk: '[]',
    advice: '可以再补实验。',
    delta: JSON.stringify({
      kind: 'revise',
      risk: [{ dimension: 'evidence', prev: 82, now: 57, dir: -1, source: 'doc_diff' }],
      perf: [],
      claims: {
        prevTotal: 17,
        nowTotal: 17,
        kept: 16,
        added: [{ text: '新问题', dimension: 'evidence', risk: 3 }],
        removed: [{ text: '旧问题一', risk: 3 }, { text: '旧问题二', risk: 4 }],
        addedTotal: 2,
        removedTotal: 7,
        absenceFilled: 1,
      },
      prevOverall: 75,
      nowOverall: 62,
      comparable: 3,
      changed: 2,
    }),
    report_created_at: '2026-12-14T14:26:05.000Z',
    reviewed_count: 3,
    ...overrides,
  };
}

test('质询记录：revise 行从落库快照聚合风险与表现，并给出负的风险分差和复核进度', () => {
  const items = historyItemsOf([row()]);
  assert.equal(items.length, 1);
  const it = items[0];
  assert.equal(it.id, 's-revise');
  assert.equal(it.mode, 'revise');
  assert.equal(HISTORY_MODE_LABEL[it.mode], '改后重审');
  assert.equal(it.docName, 'sample-paper.revised.docx');
  // (70*3 + 90*5) / (3+5) = 82.5 → 83；depth/expression 没有有效风险分，按缺失跳过。
  assert.equal(it.risk, 83);
  // (60 + 80) / 2 = 70；未问到的维度 null 不参与平均。
  assert.equal(it.performance, 70);
  assert.equal(it.reportId, 's-revise');
  assert.deepEqual(it.delta, {
    kind: 'revise',
    prevRisk: 75,
    nowRisk: 62,
    riskChange: -13,
    removedTotal: 7,
    reviewable: 2,
    reviewed: 2,
    added: 2,
  });
});

test('质询记录：drill 绝不输出材料风险分差，忽略混入的 prevOverall/nowOverall', () => {
  const it = historyItemsOf([
    row({
      session_id: 's-drill',
      report_id: 's-drill',
      mode: 'drill',
      delta: JSON.stringify({ kind: 'drill', prevOverall: 75, nowOverall: 62, risk: [{ dimension: 'logic', prev: 75, now: 62 }], perf: [] }),
      reviewed_count: 4,
    }),
  ])[0];
  assert.equal(it.mode, 'drill');
  assert.equal(HISTORY_MODE_LABEL[it.mode], '同材料复练');
  assert.deepEqual(it.delta, {
    kind: 'drill',
    prevRisk: null,
    nowRisk: null,
    riskChange: null,
    removedTotal: 0,
    reviewed: 0,
    added: 0,
  });
});

test('质询记录：进行中的场次没有报告与分数，仍带材料名和可继续的 id', () => {
  const it = historyItemsOf([
    {
      session_id: 's-open',
      doc_id: 'd-open',
      doc_name: '我的答辩稿.pdf',
      mode: 'quick',
      state: 'ASKING',
      started_at: '2026-12-14T14:30:00.000Z',
      ended_at: null,
      report_id: null,
      material_risk: null,
      performance: null,
      delta: null,
      report_created_at: null,
      reviewed_count: 0,
    },
  ])[0];
  assert.equal(it.reportId, null);
  assert.equal(it.risk, null);
  assert.equal(it.performance, null);
  assert.equal(it.delta, null);
  assert.equal(it.docName, '我的答辩稿.pdf');
  assert.equal(it.state, 'ASKING');
});

test('质询记录：坏 JSON / 空字段降级为未出分而不是 0 分或抛错', () => {
  const items = historyItemsOf([
    row({ session_id: 's-bad', material_risk: '{oops', performance: 'not-json', delta: '[]', doc_name: null, mode: 'mystery' }),
    row({ session_id: 's-empty', material_risk: '[]', performance: '[]', delta: 'null' }),
  ]);
  assert.equal(items.length, 2);
  for (const it of items) {
    assert.equal(it.risk, null);
    assert.equal(it.performance, null);
    assert.equal(it.delta, null);
  }
  assert.equal(items[0].docName, '未命名材料');
  assert.equal(items[0].mode, 'unknown');
  assert.equal(HISTORY_MODE_LABEL[items[0].mode], '质询');
});

test('质询记录：数组中的坏元素不拖垮整行，全为 null 的风险格子显示为 null', () => {
  const badCells = JSON.stringify([null, 7, { risk_score: '80' }, { risk_score: null, claims: 5 }]);
  const it = historyItemsOf([row({ material_risk: badCells, performance: JSON.stringify([null, { score: '70' }, { score: null }]) })])[0];
  assert.equal(it.risk, null);
  assert.equal(it.performance, null);
});

test('质询记录：旧报告没有全场分时不算分差；复核进度对超界值钳制', () => {
  const oldDelta = JSON.stringify({
    kind: 'revise',
    claims: { removed: [{ text: '旧问题' }], removedTotal: 2 },
  });
  const it = historyItemsOf([row({ delta: oldDelta, reviewed_count: 99 })])[0];
  assert.equal(it.delta?.prevRisk, null);
  assert.equal(it.delta?.nowRisk, null);
  assert.equal(it.delta?.riskChange, null);
  assert.equal(it.delta?.removedTotal, 2);
  assert.equal(it.delta?.reviewable, 1);
  assert.equal(it.delta?.reviewed, 1);
});

test('长文复核按报告保存的不同复核键计数，保留未再检出总量', () => {
  const removed = ['甲', '乙', '丙', '丁', '戊'].map(text => ({ text }));
  const delta = JSON.stringify({ kind: 'revise', claims: { removed, removedTotal: 53 } });
  const item = historyItemsOf([row({ delta, reviewed_count: 5 })])[0];
  assert.equal(item.delta?.reviewed, 5);
  assert.equal(item.delta?.reviewable, 5);
  assert.equal(item.delta?.removedTotal, 53);
});

test('质询记录：跨计分口径的旧报告不显示风险差', () => {
  const d = JSON.stringify({
    kind: 'revise',
    prevOverall: 75,
    nowOverall: 62,
    caliberMismatch: true,
    claims: { removedTotal: 3, removed: [{ text: '旧问题一' }, { text: '旧问题二' }, { text: '旧问题三' }] },
  });
  const it = historyItemsOf([row({ delta: d })])[0];
  assert.equal(it.delta?.riskChange, null);
  assert.equal(it.delta?.prevRisk, null);
  assert.equal(it.delta?.nowRisk, null);
  assert.equal(it.delta?.reviewed, 3);
});

test('质询记录：输入顺序保持（最新在前由 API 查询负责）；空行被跳过', () => {
  const items = historyItemsOf([
    row({ session_id: 'new', started_at: '2026-12-14T15:00:00.000Z' }),
    { session_id: null },
    row({ session_id: 'old' }),
  ]);
  assert.deepEqual(items.map((x) => x.id), ['new', 'old']);
});

test('质询记录：API 只读、查已复核三态、按开始时间倒序最多 50 条', () => {
  const src = fs.readFileSync(ROOT + '/app/api/history/route.ts', 'utf8');
  assert.match(src, /from '@\/lib\/db'/);
  assert.match(src, /historyItemsOf\(rows\)/);
  assert.match(src, /order by s\.started_at desc/);
  assert.match(src, /limit 50/);
  assert.match(src, /rr\.verdict in \('solved','partial','open'\)/);
  assert.doesNotMatch(src, /\b(insert|update|delete|replace)\b/i, '记录 API 必须只读');
  assert.doesNotMatch(src, /callLLM|aggregateMaterialRisk/, '记录 API 不得调模型或重算 claims');
});

test('质询记录：页面展示事实、有加载/错误/空态，不写 HTML 注入、不出现本地服务域名', () => {
  const page =
    fs.readFileSync(ROOT + '/app/history/page.tsx', 'utf8') +
    fs.readFileSync(ROOT + '/app/history/HistoryClient.tsx', 'utf8');
  const css = fs.readFileSync(ROOT + '/app/history/history.css', 'utf8');
  assert.match(page, /\/api\/history/);
  assert.match(page, /重新读取/);
  assert.match(page, /NO RECORDS YET/);
  assert.match(page, /查看报告 →/);
  assert.match(page, /继续这场质询 →/);
  assert.match(page, /负值表示材料风险下降/);
  assert.match(page, /同材料练习 · 只比临场表现/);
  assert.match(page, /人工复核/);
  assert.match(page, /it\.docName/);
  assert.doesNotMatch(page, /dangerouslySetInnerHTML/);
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, '组件 CSS 禁止十六进制颜色');
  assert.doesNotMatch(css, /https?:\/\//, '不引外部字体/图片资源');
});

test('质询记录：首页、报告、上传页都有可回访入口，真实模式材料行是链接', () => {
  const home = fs.readFileSync(ROOT + '/app/page.tsx', 'utf8');
  const report = fs.readFileSync(ROOT + '/app/report/[id]/page.tsx', 'utf8');
  const upload = fs.readFileSync(ROOT + '/app/upload/page.tsx', 'utf8');
  assert.match(home, /href="\/history"/);
  assert.match(home, /质询记录/);
  assert.match(report, /import Link from 'next\/link'/);
  assert.match(report, /<Link className="report-nav-link" href="\/history">质询记录<\/Link>/);
  assert.match(report, /<Link href="\/history">← 返回质询记录<\/Link>/);
  assert.match(upload, /<Link\b[^>]*href=\{docUrl\(d\.id\)\}/s, '已接入的材料行必须可以打开继续');
  assert.match(upload, /className="ribbon-link"[^>]*href="\/history"/s);
  assert.match(upload, /<span className="go" aria-hidden="true">→<\/span>/);
  const uploadCss = fs.readFileSync(ROOT + '/app/upload/upload.css', 'utf8');
  assert.match(
    uploadCss,
    /@media \(max-width: 520px\)[\s\S]*?\.list \.row \.nm\s*\{[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere;/,
    '窄屏真实模式材料名必须完整换行，不被省略号截断',
  );
});
