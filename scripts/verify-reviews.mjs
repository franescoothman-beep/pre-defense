// scripts/verify-reviews.mjs —— 人工复核接口的端到端验证（W4-C）
//
// 【验什么】
//   ① 未写行时 GET 出来的 reviews 全是 unreviewed（不许预勾"已解决"）；
//   ② PATCH 能写入，且 GET 能读回；
//   ③ verdict 越界 → 400，且**没有**留下任何行；
//   ④ 写复核结论**不改变 reports 表的任何字节**（报告不可变）。
//
// ④ 是这里最重要的一条：报告是"这场评审发生时的证据快照"，
// 人工复核是事后追加的判断。混在一起会让"刷新两次读到同一份报告"失效。
//
// 用法（先起 MOCK 服务 + 至少跑过一场 revise）：
//   BASE=http://127.0.0.1:3111 node scripts/verify-reviews.mjs [reportId]

import { DatabaseSync } from 'node:sqlite';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3111';
let failures = 0;

function check(ok, label, detail = '') {
  console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
}

/** reports 行的完整快照（用于"写复核前后逐字节相同"的比对） */
function snapshotReports(reportId) {
  const db = new DatabaseSync('data/app.db', { readOnly: true });
  try {
    const row = db.prepare('select * from reports where session_id = ?').get(reportId);
    return JSON.stringify(row ?? null);
  } finally {
    db.close();
  }
}

async function main() {
  // 找一份带 delta 的报告（改稿重审那场）
  const db = new DatabaseSync('data/app.db', { readOnly: true });
  const rows = db
    .prepare("select session_id, delta from reports where delta is not null and delta != '' order by rowid desc limit 5")
    .all();
  db.close();

  const withDelta = rows.find((r) => {
    try {
      return (JSON.parse(String(r.delta))?.claims?.removed?.length ?? 0) > 0;
    } catch {
      return false;
    }
  });

  const reportId = process.argv[2] ?? (withDelta ? String(withDelta.session_id) : null);
  if (!reportId) {
    console.error('[FAIL] 库里找不到带「本次未再检出」条目的报告 —— 先跑一场 revise（node scripts/verify-demo-revise.mjs）');
    process.exit(1);
  }
  console.log(`[目标报告] ${reportId.slice(0, 8)}`);

  // ── ① 初始状态：全是 unreviewed ─────────────────────────────────────────
  const before = await (await fetch(`${BASE}/api/reports/${reportId}`)).json();
  const reviews = before.context?.reviews ?? [];
  console.log(`[初始] context.reviews ${reviews.length} 条`);
  check(reviews.length > 0, '报告带出了 reviews 数组（页面要据此渲染四态开关）');
  check(
    reviews.every((r) => r.verdict === 'unreviewed'),
    '未写过行时全部是 unreviewed（不许预勾"已解决"）',
    reviews.map((r) => r.verdict).join(','),
  );
  check(
    reviews.every((r) => r.updatedAt === null && r.note === ''),
    '未写过行时 updatedAt 为 null、note 为空',
  );

  const target = reviews[0];
  console.log(`[目标条目] ${String(target.text).slice(0, 30)}`);

  // ── ② 写一条，读回 ──────────────────────────────────────────────────────
  const patch = await fetch(`${BASE}/api/reports/${reportId}/reviews`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ claimKey: target.claimKey, verdict: 'partial', note: '补了划分规则，但没给置信区间' }),
  });
  const pj = await patch.json();
  check(patch.ok && pj.ok === true, 'PATCH 写入成功', `HTTP ${patch.status}`);
  check(pj.review?.verdict === 'partial', '回传的 verdict 是写入值');

  const after = await (await fetch(`${BASE}/api/reports/${reportId}`)).json();
  const reread = (after.context?.reviews ?? []).find((r) => r.claimKey === target.claimKey);
  check(reread?.verdict === 'partial', 'GET 能读回刚写的 verdict');
  check(reread?.note === '补了划分规则，但没给置信区间', '备注原样读回');

  // ── ③ 越界 verdict → 400，且不落行 ─────────────────────────────────────
  const bad = await fetch(`${BASE}/api/reports/${reportId}/reviews`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ claimKey: 'some-key', verdict: 'fixed', note: '' }),
  });
  const bj = await bad.json();
  check(bad.status === 400, '越界 verdict 返回 400', `实得 ${bad.status}`);
  check(bj.allowed?.length === 4, '报错里列出允许的四个值');
  const afterBad = await (await fetch(`${BASE}/api/reports/${reportId}`)).json();
  check(
    !(afterBad.context?.reviews ?? []).some((r) => r.claimKey === 'some-key'),
    '越界请求没有留下任何行',
  );

  // ── ④ 报告不可变 ────────────────────────────────────────────────────────
  const snapBefore = snapshotReports(reportId);
  await fetch(`${BASE}/api/reports/${reportId}/reviews`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ claimKey: target.claimKey, verdict: 'solved', note: '改成已解决' }),
  });
  const snapAfter = snapshotReports(reportId);
  check(snapBefore === snapAfter, '写复核结论前后，reports 行逐字节相同（报告不可变）');

  // ── ⑤ 备注清洗 ──────────────────────────────────────────────────────────
  await fetch(`${BASE}/api/reports/${reportId}/reviews`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ claimKey: target.claimKey, verdict: 'open', note: 'x'.repeat(500) }),
  });
  const longRes = await (await fetch(`${BASE}/api/reports/${reportId}`)).json();
  const longNote = (longRes.context?.reviews ?? []).find((r) => r.claimKey === target.claimKey)?.note ?? '';
  check(longNote.length === 200, '超长备注截到 200 字（不丢整条结论）', `实得 ${longNote.length}`);

  console.log('');
  if (failures > 0) {
    console.error(`✖ ${failures} 项失败`);
    process.exit(1);
  }
  console.log('[OK] 人工复核接口全部通过：默认未复核 · 可写可读 · 越界拒绝 · 报告行不可变 · 备注截断');
}

main().catch((e) => {
  console.error('[FAIL]', e.message);
  process.exit(1);
});
