import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  cleanNote,
  isVerdict,
  REVIEW_VERDICTS,
  REVIEW_LABEL,
  REVIEW_NOTE_MAX,
  reviewsForItems,
  upsertReview,
} from '../lib/review.ts';
import { claimKey } from '../lib/report.ts';

/**
 * 人工复核结论（W4-C）的测试。
 *
 * 【要守住的三件事】
 *   ① **默认不写行**：没有人工判断时一律 unreviewed，页面不许预勾「已解决」。
 *      这是诚信底线——系统只能说"这一轮没再抽到"，说"你修好了"要有人的判断。
 *   ② **报告行不可变**：写复核结论**不许**碰 reports 表的任何列。
 *   ③ **键必须与 claimDiffOf 同源**：两边用同一个归一化，否则复核结论会对不上条目。
 */

const ROOT = process.cwd();
const pageSrc = fs.readFileSync(path.join(ROOT, 'app', 'report', '[id]', 'page.tsx'), 'utf8');
const dbSrc = fs.readFileSync(path.join(ROOT, 'lib', 'db.ts'), 'utf8');
const routeSrc = fs.readFileSync(path.join(ROOT, 'app', 'api', 'reports', '[id]', 'reviews', 'route.ts'), 'utf8');

// ── 取值域 ──────────────────────────────────────────────────────────────────

test('verdict 只接受四个值，越界一律拒绝（不猜最近值）', () => {
  assert.deepEqual([...REVIEW_VERDICTS], ['solved', 'partial', 'open', 'unreviewed']);
  assert.ok(isVerdict('solved'));
  assert.ok(isVerdict('unreviewed'));
  assert.ok(!isVerdict('fixed'));
  assert.ok(!isVerdict(''));
  assert.ok(!isVerdict(null));
  assert.ok(!isVerdict(1));
});

test('标签齐全，且「未复核」是默认态（不是「已解决」）', () => {
  for (const v of REVIEW_VERDICTS) {
    assert.ok(REVIEW_LABEL[v], `${v} 缺中文标签`);
  }
  assert.equal(REVIEW_LABEL.unreviewed, '未复核');
  // 反例守卫：默认态绝不能标成「已解决」
  assert.notEqual(REVIEW_LABEL.unreviewed, REVIEW_LABEL.solved);
  assert.equal(REVIEW_ORDER_FIRST(), 'unreviewed', '四态开关的顺序必须从未复核开始');
});

/** 页面里 REVIEW_ORDER 的第一个元素 —— 用源码断言，避免把它导出成公共 API */
function REVIEW_ORDER_FIRST(): string {
  const m = pageSrc.match(/const REVIEW_ORDER[^=]*=\s*\[([^\]]+)\]/);
  assert.ok(m, '页面里找不到 REVIEW_ORDER');
  return m[1].split(',')[0].replace(/['"\s]/g, '');
}

// ── 备注清洗 ────────────────────────────────────────────────────────────────

test('cleanNote：去控制字符、压空白、截到 200 字', () => {
  assert.equal(cleanNote('  正常  备注  '), '正常 备注');
  assert.equal(cleanNote('带\u0000控制\u001F字符'), '带控制字符');
  assert.equal(cleanNote(null), '');
  assert.equal(cleanNote(123), '');
  const long = 'x'.repeat(500);
  assert.equal(cleanNote(long).length, REVIEW_NOTE_MAX);
});

// ── 写入参数校验 ────────────────────────────────────────────────────────────

test('upsertReview：空 claimKey 与越界 verdict 都在写库前被拒', () => {
  const a = upsertReview('report-x', '', 'solved', '');
  assert.equal(a.ok, false);
  if (!a.ok) assert.equal(a.code, 'E_KEY');

  const b = upsertReview('report-x', 'k', 'fixed' as never, '');
  assert.equal(b.ok, false);
  if (!b.ok) {
    assert.equal(b.code, 'E_VERDICT');
    // 报错文案要列出允许值，否则用户不知道该填什么
    assert.match(b.message, /solved/);
    assert.match(b.message, /unreviewed/);
  }
});

// ── 数据库与不变式 ──────────────────────────────────────────────────────────

test('report_reviews 表存在，且是独立表（不往 reports 加列）', () => {
  assert.match(dbSrc, /CREATE TABLE IF NOT EXISTS report_reviews/, '要有 report_reviews 表');
  assert.match(dbSrc, /PRIMARY KEY\(report_id, claim_key\)/, '复合主键要钉住"一份报告一条质疑点一条结论"');
  // reports 表的定义里不许出现 verdict/note 这类复核字段
  const reportsDef = dbSrc.slice(dbSrc.indexOf('CREATE TABLE IF NOT EXISTS reports('), dbSrc.indexOf('CREATE TABLE IF NOT EXISTS llm_logs'));
  assert.ok(!reportsDef.includes('verdict'), 'reports 表不许加 verdict 列（报告不可变）');
  assert.ok(!reportsDef.includes('review'), 'reports 表不许加 review 列');
});

test('写复核结论不许触碰 reports 表（报告行不可变）', () => {
  // 整个 PATCH 路由里只允许一条对 reports 的 select（存在性校验）
  const writeHits = [...routeSrc.matchAll(/q\.(run|all|get)\(/g)].map((m) => m[1]);
  assert.ok(!writeHits.includes('run'), '复核路由不应对任何表做无保护的写——写入统一走 upsertReview');
  assert.match(routeSrc, /select session_id from reports where session_id = \?/, '只允许"报告是否存在"这一次只读查询');
  // 不许出现 update reports / insert into reports / delete from reports
  assert.ok(!/update\s+reports/i.test(routeSrc), '不许 update reports');
  assert.ok(!/insert\s+into\s+reports/i.test(routeSrc), '不许 insert reports');
  assert.ok(!/delete\s+from\s+reports/i.test(routeSrc), '不许 delete reports');
});

// ── 键同源 ──────────────────────────────────────────────────────────────────

test('claimKey 与 claimDiffOf 同源（复核结论才能对上条目）', () => {
  // lib/review.ts 必须 import 自 lib/report.ts，不许自己再写一套归一化
  const reviewSrc = fs.readFileSync(path.join(ROOT, 'lib', 'review.ts'), 'utf8');
  assert.match(reviewSrc, /import \{ claimKey \} from '\.\/report'/, 'review.ts 必须复用 report.ts 的 claimKey');
  // 行为一致性：同一句话两种标点写法必须得到同一个键
  const a = claimKey('评测集与调优集 完全重合，96.8%！');
  const b = claimKey('评测集与调优集完全重合 96.8');
  assert.equal(a, b);
});

test('reviewsForItems：没写过行的条目一律补成 unreviewed', () => {
  // 不连库，只验"缺省值"这条语义：不存在时不能凭空造出 solved
  const empty = reviewsForItems('__no_such_report__', [{ text: '某条质疑点' }]);
  assert.equal(empty.length, 1);
  assert.equal(empty[0].verdict, 'unreviewed', '缺省必须是未复核');
  assert.equal(empty[0].note, '');
  assert.equal(empty[0].updatedAt, null);
  // 键要按 claimKey 归一化，供页面与后端对齐
  assert.equal(empty[0].claimKey, claimKey('某条质疑点'));
});

// ── 页面接线 ────────────────────────────────────────────────────────────────

test('页面：四态开关存在，且默认按钮是「未复核」', () => {
  assert.match(pageSrc, /REVIEW_ORDER/, '要有四态开关的顺序定义');
  assert.match(pageSrc, /rv-btn/, '要有开关样式类');
  assert.match(pageSrc, /aria-pressed/, '开关要有可访问状态');
  // 初始值来自服务端，缺省 unreviewed
  assert.match(pageSrc, /reviews\[key\]\s*\?\?\s*'unreviewed'/, '缺省必须回落到 unreviewed');
});

test('页面：写失败时显示错误，而不是假装已保存（不做乐观更新）', () => {
  assert.match(pageSrc, /setSaveErr/, '要有错误状态');
  assert.match(pageSrc, /rv-err/, '要把错误显示出来');
  // 以服务端回传的 verdict 为准
  assert.match(pageSrc, /j\.review\?\.verdict \?\? verdict/, '要采信服务端回传的值');
});

test('页面：人工复核块与「本次未再检出」同组（同一条目旁边就是判定）', () => {
  // 【不能用 indexOf 找第一处「本次未再检出」】那一处是**注释**
  //（注释在解释"为什么不能写改掉了"），从它开始的窗口根本到不了 JSX。
  // 所以按"真正渲染出这句话的那一行"来定位：`本次未再检出 {totalOf.removed} 条`。
  const i = pageSrc.indexOf('本次未再检出 {totalOf.removed}');
  assert.ok(i > 0, '找不到渲染「本次未再检出」的那处 JSX');
  const region = pageSrc.slice(i, pageSrc.indexOf('{totalOf.added > 0 ?', i));
  assert.ok(region.includes('cd-review'), '复核开关必须紧跟在「本次未再检出」的条目里');
  assert.match(region, /filtered\.slice\(first, first \+ pageSize\)\.map/, '只渲染当前页的复核开关');
});

// ── 样式纪律 ────────────────────────────────────────────────────────────────

test('复核开关样式只用 token，不写十六进制', () => {
  const css = fs.readFileSync(path.join(ROOT, 'app', 'report', '[id]', 'report.css'), 'utf8');
  for (const sel of ['.rv-btn', '.rv-btn.is-on', '.rv-err']) {
    const i = css.indexOf(sel);
    assert.ok(i > 0, `CSS 缺 ${sel}`);
    const block = css.slice(i, css.indexOf('}', i) + 1);
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(block), `${sel} 里出现了十六进制颜色`);
  }
});

test('复核开关不新增 @keyframes（动效账仍只有 quote-pulse）', () => {
  const css = fs.readFileSync(path.join(ROOT, 'app', 'report', '[id]', 'report.css'), 'utf8');
  const frames = [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]);
  assert.deepEqual(frames, ['quote-pulse']);
});
