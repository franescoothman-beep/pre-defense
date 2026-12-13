// app/api/reports/[id]/reviews/route.ts —— 人工复核结论（PATCH 写入）
//
// 【为什么是独立路由而不是并进 GET /api/reports/[id]】
// 写和读的约束完全不同：GET 要把复核结论**附带**出来（页面一次拿全），
// 而 PATCH 只写一行、且**绝不允许碰 reports 表的任何列**。
// 放两个文件里，"报告不可变"这条约束才有地方写清楚并被测试盯住。
//
// 【为什么不允许"猜一个最接近的 verdict"】
// verdict 是用户对"这条改了没有"的判断，手误提交一个越界值时必须报错，
// 而不是静默落到某个合法值上 —— 那会把一次误触变成一条看似有效的结论。

import { q } from '@/lib/db';
import { upsertReview, REVIEW_VERDICTS } from '@/lib/review';

export const dynamic = 'force-dynamic';

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id: reportId } = await ctx.params;

  // 报告必须存在：否则复核结论会挂在一份不存在的报告上（孤儿行）
  const exists = q.get('select session_id from reports where session_id = ?', reportId);
  if (!exists) {
    return Response.json({ ok: false, code: 'E_NO_REPORT', message: '找不到这份报告。' }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, code: 'E_FORM', message: '请求体不是合法 JSON。' }, { status: 400 });
  }

  const b = (body ?? {}) as { claimKey?: unknown; verdict?: unknown; note?: unknown };
  const r = upsertReview(reportId, b.claimKey, b.verdict, b.note);
  if (!r.ok) {
    return Response.json(
      { ok: false, code: r.code, message: r.message, allowed: REVIEW_VERDICTS },
      { status: 400 },
    );
  }

  // 回传写入后的那一行：调用方不需要再 GET 一次来确认
  const row = q.get(
    'select claim_key, verdict, note, updated_at from report_reviews where report_id = ? and claim_key = ?',
    reportId,
    String(b.claimKey).trim(),
  );
  return Response.json({ ok: true, review: row ?? null });
}
