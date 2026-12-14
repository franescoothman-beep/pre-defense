import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  escapeMarkdownText,
  exportFilenameOf,
  reportToMarkdown,
  type ExportReport,
} from '../lib/report-export.ts';

const ROOT = process.cwd();

function sample(): ExportReport {
  return {
    ok: true,
    reportId: 'report-abc12345',
    degraded: false,
    material_risk: [
      {
        dimension: 'evidence',
        label: '证据',
        risk_score: 72,
        claims: 5,
        absence: 1,
        scored: 4,
        pending: 1,
        covered: true,
        askedInSession: true,
        comment: '需要补独立测试与消融。',
        locators: [
          { blockIdx: 4, page: 2, section: '数据与方法', quote: '800 条评测集', kind: 'quote', verified: 1 },
          { blockIdx: 9, page: null, section: '局限', quote: '', kind: 'absence', scope: '§局限与展望' },
        ],
      },
      {
        dimension: 'logic',
        label: '逻辑链',
        risk_score: null,
        claims: 3,
        absence: 0,
        pending: 3,
        covered: true,
        askedInSession: false,
        comment: '引文均未通过逐字校验。',
        locators: [],
      },
      {
        dimension: 'depth',
        label: '技术深度',
        risk_score: null,
        claims: 0,
        absence: 0,
        covered: false,
        askedInSession: true,
        comment: '',
        locators: [],
      },
    ],
    performance: [
      { dimension: 'evidence', label: '证据', score: 68, comment: '回答能给出样本来源。', covered: true },
      { dimension: 'depth', label: '技术深度', score: null, comment: '', covered: false },
    ],
    coverage: {
      note: '本场覆盖 2/4 维。',
      risk: { covered: 2, total: 4 },
      perf: { covered: 1, total: 4 },
      absentDimensions: ['depth', 'expression'],
    },
    high_risk: [
      {
        claimId: 'claim-1',
        dimension: 'evidence',
        risk: 5,
        verified: 1,
        locatorKind: 'quote',
        actionable: false,
        text: '96.8% 是在调优集上测得的吗？',
        question: '独立测试集上的结果是多少？',
        why: '调优与评测使用同一批样本。',
        suggestion: '补留出集与消融实验。',
        quote: '800 条评测集',
        section: '数据与方法',
        page: 2,
        blockIdx: 4,
      },
      {
        claimId: 'claim-2',
        dimension: 'logic',
        risk: 4,
        verified: 0,
        locatorKind: 'quote',
        actionable: false,
        text: '未通过逐字校验的质疑点。',
        quote: '模型转述的引文',
      },
      {
        claimId: 'claim-3',
        dimension: 'depth',
        risk: 4,
        verified: null,
        locatorKind: 'absence',
        scope: '§局限',
        scopeValid: true,
        actionable: true,
        text: '缺少失败案例分析。',
        question: '失败时系统怎么处理？',
        suggestion: '补充失败样例和兜底策略。',
      },
    ],
    advice: '先补独立测试，再准备失败样例。',
    context: {
      sessionId: 'report-abc12345',
      docId: 'doc-1',
      docName: '毕业论文终稿',
      mode: 'quick',
      modeLabel: '快速档 · 3 位评委',
      judgeCount: 3,
      mains: 3,
      mainsPlanned: 3,
      endedAt: '2026-12-14T12:00:00.000Z',
      overallRisk: 61,
      overallPerf: 74,
      totals: { scored: 6, pending: 3, caliber: 'v3-scope-checked' },
      mock: true,
      reviews: [{ claimKey: 'ABc', verdict: 'partial' }],
      trajectory: [
        {
          turnId: 'turn-1',
          seq: 1,
          round: 1,
          kind: 'followup',
          personaName: '证据席评委',
          dimension: 'evidence',
          question: '独立测试结果在哪里？',
          answer: '目前还没有独立测试。',
          score: 4,
          verifiedOk: 1,
          claimId: 'claim-1',
          blockIdx: 4,
          page: 2,
          section: '数据与方法',
          quote: '800 条评测集',
          locatorKind: 'quote',
        },
      ],
    },
  };
}

test('导出：两个总览分方向相反，且只取已保存的 context 分数，不重算', () => {
  const md = reportToMarkdown(sample(), { exportedAt: '2026-12-14T15:00:00.000Z' });

  assert.match(md, /^# 预演 · 答辩风险报告/m);
  assert.match(md, /\*\*材料风险（越高越危险）\*\*：61 \/ 100/);
  assert.match(md, /\*\*临场表现（越高越好）\*\*：74 \/ 100/);
  // 材料风险格子里的 72 不应成为总览分
  assert.ok(!md.includes('材料风险（越高越危险）**：72 / 100'));
  assert.match(md, /计分 6 条 · 待核验 3 条 · 共 8 条质疑点/);
  assert.match(md, /v3-scope-checked（只计已核验引文与合法缺失范围；待核验不计分）/);
  assert.match(md, /MOCK 演示模式/);
  assert.match(md, /本场未覆盖的维度：技术深度、表达/);
  assert.match(md, /本文件是页面从已保存报告排出的可读副本：不重新调用模型、不重新判分、不改写原报告。/);
});

test('导出：材料风险分清已出分 / 均未核验 / 无此维，未核验不写成 0 分', () => {
  const md = reportToMarkdown(sample());

  assert.match(md, /### 证据\n\n\*\*风险：72 \/ 100（越高越危险）\*\*/);
  assert.match(md, /- 计数：4 条计分 · 1 条待核验 · 共 5 条质疑点 · 其中 1 条可补缺失/);
  assert.match(md, /BLOCK 4 · P2 · § 数据与方法 · 逐字命中：800 条评测集/);
  assert.match(md, /缺失类 · 检索范围：§局限与展望（没有可引用的原句）/);
  assert.match(md, /### 逻辑链\n\n\*\*风险：未出分 · 3 条均未核验\*\*/);
  assert.match(md, /未核验不等于零风险/);
  assert.doesNotMatch(md, /逻辑链[^\n]*0 \/ 100/);
  assert.match(md, /本场未问到这一维（切 full 档可覆盖）/);
  assert.match(md, /### 技术深度\n\n\*\*风险：未出分（材料无此维质疑点）\*\*/);
});

test('导出：临场表现越高越好，未问到的维度不伪造分数', () => {
  const md = reportToMarkdown(sample());

  assert.match(md, /## 二、临场表现（越高越好）/);
  assert.match(md, /\*\*得分：68 \/ 100（越高越好）\*\*/);
  assert.match(md, /衡量你的回答，不衡量材料；不与材料风险分共口径。/);
  assert.match(md, /### 技术深度\n\n\*\*得分：本场未问到（未出分）\*\*/);
});

test('导出：高风险条目标出核验状态，并提供可收回预演原文的链接', () => {
  const md = reportToMarkdown(sample(), { origin: 'https://rehearsal.example/' });

  assert.match(md, /### 01 · 证据 · 风险 5\/5/);
  assert.match(md, /- 校验：已核验（逐字命中原文）/);
  assert.match(md, /- 原文位置：数据与方法 · P2 · BLOCK 4/);
  assert.match(md, /- 在预演中定位原文：https:\/\/rehearsal\.example\/doc\/doc-1\?dim=evidence&claim=claim-1#claim-claim-1/);
  assert.match(md, /\*\*为什么会崩\*\*\n\n调优与评测使用同一批样本。/);
  // 第 2 条：未核验，不写成已核验
  assert.match(md, /- 校验：待核验（不计入风险分）/);
  assert.match(md, /\*\*原文引用\*\*\n\n> 模型转述的引文/);
  // 第 3 条：缺失类、可行动，没有原文引用段也带范围
  assert.match(md, /- 校验：缺失类（检索范围已核验）/);
  assert.match(md, /- 行动：请复核缺失内容/);
  assert.match(md, /- 原文位置：检索范围：§局限/);
  // 非 http(s) 的 origin 不生成链接
  const noLink = reportToMarkdown(sample(), { origin: 'javascript:alert(1)' });
  assert.ok(!noLink.includes('javascript:alert'));
});

test('导出：本机 origin 降级为站内路径，离线 Markdown 不写可点的 localhost 链接', () => {
  const route = '/doc/doc-1?dim=evidence&claim=claim-1#claim-claim-1';
  for (const origin of [
    'http://127.0.0.1:3000',
    'http://localhost:3000/',
    'http://[::1]:3000',
    'http://192.168.1.20:3000',
    'https://rehearsal.local/',
  ]) {
    const md = reportToMarkdown(sample(), { origin });
    assert.ok(
      md.includes(`- 在预演中定位原文（本机路径，需启动预演）：\`${route}\``),
      `missing local path fallback for ${origin}`,
    );
    assert.ok(!md.includes(origin), `origin should not leak as a clickable URL: ${origin}`);
    assert.match(md, /本文件可离线阅读；本机预演地址已写成站内路径/);
    assert.ok(!md.includes('使用上方“在预演中定位原文”的链接'));
  }

  const publicMd = reportToMarkdown(sample(), { origin: 'https://rehearsal.example/' });
  assert.match(publicMd, /- 在预演中定位原文：https:\/\/rehearsal\.example\/doc\//);
  assert.ok(!publicMd.includes('本机路径，需启动预演'));
  assert.match(publicMd, /使用上方“在预演中定位原文”的链接/);
});

test('导出：模型文本不能注入标题、列表、HTML、Markdown 链接或强调', () => {
  const attack =
    '## 伪造标题\n<script>alert("x")</script>\n[点我](https://evil.example)\n- 伪造列表\n1. 伪造编号\n*斜体* & `代码` | 表格';
  const escaped = escapeMarkdownText(attack);

  assert.ok(!escaped.includes('<script>'));
  assert.match(escaped, /&lt;script&gt;alert\("x"\)&lt;\/script&gt;/);
  assert.match(escaped, /\\#\\# 伪造标题/);
  assert.ok(!/(^|\n)###/.test(escaped));
  assert.ok(!/(^|\n)- 伪造列表/.test(escaped));
  assert.ok(!/(^|\n)1\. 伪造编号/.test(escaped));
  assert.match(escaped, /\\\[点我\\\]\(https:\/\/evil\.example\)/);
  assert.match(escaped, /\\\*斜体\\\*/);
  assert.match(escaped, /&amp; \\`代码\\` \\\| 表格/);

  const md = reportToMarkdown(sample());
  const injected = reportToMarkdown({
    reportId: 'r-attack',
    high_risk: [{ claimId: 'c', dimension: 'logic', risk: 3, verified: 1, actionable: false, text: attack, why: attack }],
    advice: attack,
  });
  assert.ok(!md.includes('<script>'));
  assert.ok(!injected.includes('<script>'));
  assert.ok(!injected.includes('\n## 伪造标题'));
  assert.ok(!injected.includes('\n- 伪造列表'));
  assert.ok(!injected.includes('[点我](https://evil.example)'));
});

test('导出：revise 保留已保存的负分差方向、可比性和人工复核，不把未再检出写成已改掉', () => {
  const data = sample();
  data.delta = {
    kind: 'revise',
    prevOverall: 75,
    nowOverall: 62,
    comparable: 3,
    changed: 2,
    risk: [
      { dimension: 'evidence', prev: 82, now: 57, dir: -1 },
      { dimension: 'depth', prev: 67, now: 58, dir: -1 },
    ],
    claims: {
      prevTotal: 17,
      nowTotal: 17,
      kept: 16,
      absenceFilled: 1,
      absenceIntroduced: 0,
      removed: [
        { text: 'A，B c', dimension: 'evidence', risk: 4 },
        { text: '仍未复核的条目', dimension: 'logic', risk: 2 },
      ],
      removedTotal: 5,
      added: [{ text: '新出现条目', dimension: 'evidence', risk: 4 }],
      addedTotal: 1,
      riskDown: [{ text: '下调条目', prevRisk: 5, nowRisk: 4 }],
      riskDownTotal: 7,
      riskUp: [],
      riskUpTotal: 0,
    },
  };

  const md = reportToMarkdown(data);
  assert.match(md, /## 五、材料风险分差（改后重审）/);
  assert.match(md, /风险分\*\*负值表示风险下降\*\*/);
  assert.match(md, /全部材料风险：75 → 62（-13）/);
  assert.match(md, /可比性：两侧都有有效分数的维度 3\/4，其中 2 个发生变化（其余 1 个分数没变，不是不可比）/);
  assert.match(md, /证据：82 → 57（-25，风险下降）/);
  assert.match(md, /质疑点：17 → 17 条 · 两场都还在 16 条 · 由缺失类变为可引原文 1 条/);
  assert.match(md, /本次未再检出 5 条（原始报告只保留前 2 条；其余 3 条未保存明细）/);
  assert.match(md, /系统只能说本轮未再检出，不能替人宣布已解决；每条的人工复核见下。/);
  assert.match(md, /\[证据\] · A，B c · 人工复核：部分解决/);
  assert.match(md, /\[逻辑链\] · 仍未复核的条目 · 人工复核：未复核/);
  assert.match(md, /新出现 1 条/);
  assert.ok(md.includes('新出现条目'));
  assert.match(md, /风险下调 7 条（原始报告只保留前 1 条；其余 6 条未保存明细）/);
  assert.match(md, /下调条目/);
  assert.match(md, /\[5 → 4\]/);
  assert.ok(!md.includes('改掉了'));
  assert.ok(!md.includes('已改掉'));
});

test('导出：跨计分口径不给风险分差，但质疑点增删仍保留', () => {
  const data = sample();
  data.delta = {
    kind: 'revise',
    caliberMismatch: true,
    prevOverall: 75,
    nowOverall: 62,
    risk: [{ dimension: 'evidence', prev: 82, now: 57, dir: -1 }],
    claims: { prevTotal: 3, nowTotal: 2, kept: 2, removed: [{ text: '旧口径条目', dimension: 'evidence' }], removedTotal: 1 },
  };
  const md = reportToMarkdown(data);

  assert.match(md, /本文件\*\*不给风险分差\*\*——这是口径变更，不是材料改善。/);
  assert.ok(!md.includes('全部材料风险：75'));
  assert.ok(!md.includes('证据：82 → 57'));
  assert.match(md, /质疑点：3 → 2 条 · 两场都还在 2 条/);
  assert.match(md, /旧口径条目/);
});

test('导出：drill 只比临场表现，即使 delta 上意外带风险字段也不输出', () => {
  const data = sample();
  data.delta = {
    kind: 'drill',
    prevOverall: 75,
    nowOverall: 62,
    risk: [{ dimension: 'evidence', prev: 82, now: 57, dir: -1 }],
    perf: [{ dimension: 'evidence', prev: 68, now: 80, dir: 1 }],
    claims: { prevTotal: 5, nowTotal: 5, kept: 5, removed: [{ text: '不应出现的增删' }] },
  };
  const md = reportToMarkdown(data);

  assert.match(md, /## 五、临场表现分差（同一材料复练）/);
  assert.match(md, /本场只比临场表现，不比较材料风险。/);
  assert.match(md, /证据：68 → 80（\+12，表现提升）/);
  assert.ok(!md.includes('材料风险分差'));
  assert.ok(!md.includes('全部材料风险：75'));
  assert.ok(!md.includes('证据：82 → 57'));
  assert.ok(!md.includes('不应出现的增删'));
});

test('导出：审议轨迹保留追问、评分、未作答与出处未命中提示', () => {
  const data = sample();
  data.context!.trajectory!.push({
    turnId: 'turn-2',
    seq: 2,
    round: 2,
    kind: 'main',
    personaName: '逻辑席<评委>',
    dimension: 'logic',
    question: '为什么没有基线？',
    answer: null,
    score: null,
    verifiedOk: 0,
    claimId: null,
    blockIdx: null,
    page: null,
    section: null,
    quote: '',
    locatorKind: null,
  });
  const md = reportToMarkdown(data);

  assert.match(md, /## 六、审议轨迹/);
  assert.match(md, /### 01 · 证据席评委 · 追问 · 证据 · 4\/5/);
  assert.match(md, /### 02 · 逻辑席&lt;评委&gt; · 逻辑链/);
  assert.match(md, /- 校验：出处未命中，请人工核对/);
  assert.match(md, /\*\*你的回答\*\*\n\n（未作答）/);
  assert.match(md, /逐字命中原文/);
});

test('导出：上下文缺失时仍可导出报告本体，不崩溃也不伪造轨迹', () => {
  const md = reportToMarkdown({
    reportId: 'legacy-1',
    material_risk: [{ dimension: 'evidence', label: '证据', risk_score: 50, claims: 1, absence: 0, comment: '历史评语', locators: [] }],
    performance: [],
  });

  assert.match(md, /原会话上下文缺失，本文件只导出报告本身，不含审议轨迹与复核状态。/);
  assert.match(md, /\*\*材料风险（越高越危险）\*\*：未出分/);
  assert.match(md, /\*\*临场表现（越高越好）\*\*：未出分/);
  assert.match(md, /历史评语/);
  assert.ok(!md.includes('## 六、审议轨迹'));
  assert.ok(!md.includes('MOCK 演示模式'));
});

test('导出：相同输入与选项输出逐字一致；文件名去掉路径与非法字符', () => {
  const a = reportToMarkdown(sample(), { exportedAt: '2026-12-14T15:00:00.000Z', origin: 'https://rehearsal.example' });
  const b = reportToMarkdown(sample(), { exportedAt: '2026-12-14T15:00:00.000Z', origin: 'https://rehearsal.example' });
  assert.equal(a, b);

  const name = exportFilenameOf({
    reportId: 'abcdef123456',
    context: { docName: '../论文: A/B*?"<>| 终稿\n第二行' },
  });
  assert.match(name, /^预演-.*-abcdef12\.md$/);
  assert.ok(!/[<>:"/\\|?*\u0000-\u001f]/.test(name));
  assert.ok(!name.includes('..'));
  assert.equal(exportFilenameOf({ reportId: 'x' }), '预演-答辩风险报告-x.md');
  const long = exportFilenameOf({ reportId: 'r1', context: { docName: '长'.repeat(100) } });
  assert.ok(long.length <= '预演-'.length + 40 + '-r1.md'.length);
});

test('接线：报告页有导出入口，走纯函数与 Blob 下载，不向渲染注入 HTML', () => {
  const page = fs.readFileSync(path.join(ROOT, 'app', 'report', '[id]', 'page.tsx'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'app', 'report', '[id]', 'report.css'), 'utf8');
  const lib = fs.readFileSync(path.join(ROOT, 'lib', 'report-export.ts'), 'utf8');

  assert.match(page, /import \{ exportFilenameOf, reportToMarkdown \} from '@\/lib\/report-export';/);
  assert.match(page, /className="report-export-btn"/);
  assert.match(page, /导出 Markdown/);
  assert.match(page, /new Blob\(\[md\], \{ type: 'text\/markdown;charset=utf-8' \}\)/);
  assert.match(page, /reportToMarkdown\(j, \{/);
  assert.match(page, /exportFilenameOf\(j\)/);
  // 原有注释里可以提到这个词；检查的是没有把它当 JSX 属性 / HTML 注入入口使用。
  assert.ok(!page.includes('dangerouslySetInnerHTML='));
  assert.ok(!page.includes('dangerouslySetInnerHTML:'));
  assert.ok(!lib.includes('dangerouslySetInnerHTML='));
  assert.ok(!lib.includes('fetch('));
  // 新按钮样式只用 token，不写死十六进制颜色
  const style = css.slice(css.indexOf('.report-export-btn'), css.indexOf('/* ── 覆盖缺口条'));
  assert.ok(style.length > 100);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(style));
  assert.ok(!/rgb\(|rgba\(/.test(style));
});
