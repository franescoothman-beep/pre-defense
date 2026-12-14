// app/api/history/route.ts —— 质询记录（只读）
// GET：本机 sessions 的最新 50 场，附已落库报告的总分、改稿风险变化与人工复核进度。
// 不调模型、不重算 claims、不写库；没有报告的行也返回（用户可回去继续作答）。

import { q } from '@/lib/db';
import { historyItemsOf } from '@/lib/history';

export const dynamic = 'force-dynamic';

export async function GET() {
  const rows = q.all(
    `select s.id as session_id, s.doc_id, s.mode, s.state, s.started_at, s.ended_at,
            coalesce(d.name, '未命名材料') as doc_name,
            r.session_id as report_id, r.material_risk, r.performance, r.coverage,
            r.high_risk, r.advice, r.delta, r.created_at as report_created_at,
            (select count(*) from report_reviews rr
              where rr.report_id = s.id
                and rr.verdict in ('solved','partial','open')) as reviewed_count
       from sessions s
       left join documents d on d.id = s.doc_id
       left join reports r on r.session_id = s.id
      order by s.started_at desc
      limit 50`,
  );
  return Response.json({ ok: true, items: historyItemsOf(rows) });
}
