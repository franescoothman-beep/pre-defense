import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/**
 * W4-B 改稿复核四要素的静态断言（2026-12-13）。
 *
 * 【为什么这组用源码断言，而不是渲染快照】
 * 项目没有 DOM 测试环境（node:test 直跑 TS，无 jsdom）。
 * 但这里要守的四件事都**可以从源码结构上判定**：
 *   ① 四要素在同一个 DeltaBlock 里（防"靠滚动截两条"拼成一段录屏）；
 *   ② 计数走 *Total 而不是数组长度（防"共 7 条"写成"5 条"）；
 *   ③ 不出现结论性措辞（诚信底线）；
 *   ④ 不新增 @keyframes（报告页动效账只允许 quote-pulse 一条）。
 * 更硬的行为验证在 scripts/verify-demo-revise.mjs（真跑一场 revise）。
 */

const ROOT = process.cwd();
const pageSrc = fs.readFileSync(path.join(ROOT, 'app', 'report', '[id]', 'page.tsx'), 'utf8');
const cssSrc = fs.readFileSync(path.join(ROOT, 'app', 'report', '[id]', 'report.css'), 'utf8');

/** 剥掉注释后的源码 —— 判"会不会渲染出来"时必须用这个 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const codeOnly = stripComments(pageSrc);

/** 取 DeltaBlock 函数体（从声明处到下一个顶层 function） */
function deltaBlockSrc(): string {
  const start = pageSrc.indexOf('function DeltaBlock');
  assert.ok(start > 0, '找不到 DeltaBlock');
  const next = pageSrc.indexOf('\nfunction ', start + 10);
  return pageSrc.slice(start, next > 0 ? next : undefined);
}

const deltaSrc = deltaBlockSrc();

// ── ① 四要素在同一个 DOM 块 ────────────────────────────────────────────────

test('四要素：改前 / 改后总览、可比性、质疑点增删都在 DeltaBlock 内', () => {
  assert.ok(deltaSrc.includes('delta.prevOverall'), '①改前风险总览缺失');
  assert.ok(deltaSrc.includes('delta.nowOverall'), '②改后风险总览缺失');
  assert.ok(deltaSrc.includes('delta.comparable'), '③可比性说明缺失');
  assert.ok(deltaSrc.includes('本次未再检出'), '④质疑点增删缺失');
});

test('四要素：块有 id="delta"，且 CSS 给了 scroll-margin-top（顶部横条 54px）', () => {
  assert.match(deltaSrc, /id="delta"/, 'section 必须有 id="delta"');
  assert.match(cssSrc, /\.delta\s*\{[^}]*scroll-margin-top:\s*60px/, '.delta 要有 scroll-margin-top:60px');
});

test('四要素：总览不重算 —— 页面不得再次调用 overallOfCells', () => {
  // prevOverall / nowOverall 由后端 deltaFor 用同一次 overallOfCells 算好落库。
  // 页面若自己再算一遍，就有了两套口径：一处改权重，同屏两个数字立刻矛盾。
  assert.ok(!codeOnly.includes('overallOfCells'), '报告页不允许自己算全场风险（应由后端落库）');
});

test('四要素：可比性两个数都要用（只给 changed 会把"没变"误说成"不可比"）', () => {
  assert.ok(deltaSrc.includes('delta.comparable'), '必须用 comparable');
  assert.ok(deltaSrc.includes('delta.changed'), '必须用 changed');
  // 文案里要有"分数没变，不是不可比"这层意思
  assert.match(deltaSrc, /不是不可比/, '必须显式澄清"没变"与"不可比"不是一回事');
});

// ── ② 截断自证 ──────────────────────────────────────────────────────────────

test('截断自证：四个计数都走 *Total，而不是数组长度', () => {
  for (const key of ['removedTotal', 'addedTotal', 'riskUpTotal', 'riskDownTotal']) {
    assert.ok(deltaSrc.includes(key), `DeltaBlock 没用 ${key} —— 真实总数会与列表长度混淆`);
  }
  // 反例守卫：不许把 `claims.removed.length` 直接当计数写进标签
  assert.ok(
    !/本次未再检出 \{claims\.removed\.length\}/.test(deltaSrc),
    '不许直接把 claims.removed.length 当计数 —— 那会在 7 条时显示 5 条',
  );
});

test('截断自证：截断时显式写「只列前 N 条」', () => {
  assert.match(deltaSrc, /只列前/, '截断时必须自证"只列前 N 条"');
  assert.match(deltaSrc, /cd-trunc/, '需要一行说明"括号里是真实总数"');
});

test('截断自证：旧报告缺 *Total 时退回数组长度（读数不变）', () => {
  // 旧报告的 delta 里没有这些字段，不能让页面崩或显示 0
  assert.match(deltaSrc, /removedTotal \?\?\s*claims\?\.removed\.length/, '必须有 ?? 兜底到数组长度');
});

// ── ③ 文案去结论化（诚信底线） ──────────────────────────────────────────────

test('文案：去掉注释后不含「改掉了 / 已修复 / 改对了」', () => {
  // 【为什么这里把「已解决」排除在外 —— 这是一次真实的判据修正，不是放宽】
  // W4-C 加了人工复核三态，其中一个选项的字面值就是「已解决」
  //（REVIEW_LABEL.solved）。它出现的位置是**用户可点的按钮**，
  // 语义是"人来判这条已经解决"，恰好是本产品要的东西。
  // 而被禁的那种"已解决"是**系统自己下的结论**（"系统说这条已解决"），
  // 两者的区别不在字面，而在**说话的主体**。
  // 所以判据改准：禁的是系统陈述句里的结论性措辞，
  // 由 review 那组用例单独守「默认态必须是未复核、不许预勾已解决」。
  const BANNED = ['改掉了', '已修复', '改对了'];
  const hits = BANNED.filter((w) => codeOnly.includes(w));
  assert.deepEqual(hits, [], `报告页仍含结论性措辞：${hits.join(' / ')}`);
});

test('文案：「已解决」只允许出现在人工复核标签里，不得写进系统结论句', () => {
  // 把「已解决」的每一处出现都找出来，逐处核对它是不是 REVIEW_LABEL 的定义/使用。
  const occurrences = [...codeOnly.matchAll(/已解决/g)].length;
  const labelDefs = [...codeOnly.matchAll(/solved:\s*'已解决'/g)].length;
  assert.equal(occurrences, labelDefs, `「已解决」出现 ${occurrences} 次，但只有 ${labelDefs} 处在 REVIEW_LABEL 定义里 —— 其余属于系统结论句`);
});

test('文案：含「本次未再检出」这一定性说法', () => {
  assert.ok(codeOnly.includes('本次未再检出'));
});

test('文案：「补上原文」已改成「本条由缺失类变为可引原文」', () => {
  // "补上原文"读起来像"用户补了"，实际是"系统这次能引到原文了"——
  // 与"改掉了"是同一类越界：把检测结果冒充成用户行为。
  assert.ok(!codeOnly.includes('补上原文'), '「补上原文」这个说法要去掉');
  assert.match(codeOnly, /本条由缺失类变为可引原文/, '要换成描述事实的说法');
});

// ── ④ 动效账与配色纪律 ─────────────────────────────────────────────────────

test('动效账：@keyframes 仍然只有 quote-pulse 一条', () => {
  const frames = [...cssSrc.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]);
  assert.deepEqual(frames, ['quote-pulse'], `报告页只许一条 @keyframes，实得 ${frames.join(', ')}`);
});

test('配色：新增样式不写十六进制颜色（只走 token）', () => {
  // 只查新增的那几块，避免把历史遗留问题算进来
  const addedSelectors = ['.delta-overview', '.delta-comparable', '.cd-trunc', '.delta {'];
  for (const sel of addedSelectors) {
    const i = cssSrc.indexOf(sel);
    assert.ok(i > 0, `找不到 ${sel}`);
    const block = cssSrc.slice(i, cssSrc.indexOf('}', i) + 1);
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(block), `${sel} 里出现了十六进制颜色：${block}`);
  }
});

test('负值/正值方向：revise 降是绿、升是红（与标签色同向）', () => {
  assert.match(cssSrc, /\.delta-overview \.do-val\.is-good\s*\{\s*color:\s*var\(--green\)/, '下降要用竹青');
  assert.match(cssSrc, /\.delta-overview \.do-val\.is-bad\s*\{\s*color:\s*var\(--red\)/, '上升要用朱红');
});

// ── 类型同步 ────────────────────────────────────────────────────────────────

test('前端 Delta 类型已同步后端新增字段', () => {
  for (const field of ['prevOverall', 'nowOverall', 'comparable', 'changed']) {
    assert.match(pageSrc, new RegExp(`${field}\\??:`), `Delta 类型缺 ${field}`);
  }
  for (const field of ['addedTotal', 'removedTotal', 'riskUpTotal', 'riskDownTotal']) {
    assert.match(pageSrc, new RegExp(`${field}\\??:`), `ClaimDiff 类型缺 ${field}`);
  }
});
