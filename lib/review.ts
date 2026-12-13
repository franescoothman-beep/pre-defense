// lib/review.ts —— 人工复核结论（三态 + 未复核默认值）
//
// 【它解决什么】改稿重审里「本次未再检出 N 条」是**系统的检测结果**，不是用户确认的结论。
// 系统只能说"这一轮我没再抽到这条"，不能说"你已经修好了"——
// 因为"没再检出"至少有三种原因：真的改了、模型这次没抽到、原句措辞变了导致文本对齐失败。
// 所以产品要给出一个地方让**人**下判断：已解决 / 部分解决 / 仍未解决 / 未复核。
//
// 【为什么单独一张表，不加列到 reports】见 lib/db.ts 里 report_reviews 的注释：
// 报告行是"评审发生时的证据快照"，落库后必须不可变；人工复核是事后追加的判断。
//
// 【version 位】verdict 只接受这四个值。越界直接 400，
// 不做"猜一个最接近的"——那会把用户的手误变成一条看似合法的结论。

import { q } from './db';
import { claimKey } from './report';

export const REVIEW_VERDICTS = ['solved', 'partial', 'open', 'unreviewed'] as const;
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];

/** 给 UI 的中文标签。默认态必须是「未复核」，不许预勾「已解决」 */
export const REVIEW_LABEL: Record<ReviewVerdict, string> = {
  solved: '已解决',
  partial: '部分解决',
  open: '仍未解决',
  unreviewed: '未复核',
};

/** 备注最大长度（超出截断，不报错——用户写多了不该丢整条结论） */
export const REVIEW_NOTE_MAX = 200;

export type ReviewRow = {
  claimKey: string;
  verdict: ReviewVerdict;
  note: string;
  updatedAt: string | null;
};

/**
 * 清洗备注：去掉控制字符、压空白、截到 200 字。
 *
 * 为什么必须清控制字符：备注会原样渲染进页面。
 * 若允许 \u0000-\u001F，轻则排版错乱，重则把终端转义序列带进日志。
 * 与 lib/security.ts 的 displayNameOf 同一套思路，但不引新依赖。
 */
export function cleanNote(input: unknown): string {
  if (typeof input !== 'string') return '';
  const s = input
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > REVIEW_NOTE_MAX ? s.slice(0, REVIEW_NOTE_MAX) : s;
}

export function isVerdict(v: unknown): v is ReviewVerdict {
  return typeof v === 'string' && (REVIEW_VERDICTS as readonly string[]).includes(v);
}

/** 读某份报告的全部复核结论（已是 { claimKey → ReviewRow } 的 Map） */
export function reviewsOf(reportId: string): Map<string, ReviewRow> {
  const rows = q.all(
    'select claim_key, verdict, note, updated_at from report_reviews where report_id = ?',
    reportId,
  );
  const out = new Map<string, ReviewRow>();
  for (const r of rows) {
    const verdict = isVerdict(r.verdict) ? (r.verdict as ReviewVerdict) : 'unreviewed';
    out.set(String(r.claim_key), {
      claimKey: String(r.claim_key),
      verdict,
      note: cleanNote(r.note),
      updatedAt: r.updated_at === null || r.updated_at === undefined ? null : String(r.updated_at),
    });
  }
  return out;
}

/**
 * 给一组"本次未再检出"的条目配上复核状态。
 *
 * 缺省一律 unreviewed —— 这**不是**"默认已解决"。
 * 页面据此渲染四态开关的初始位置，用户没动过就是未复核。
 */
export function reviewsForItems(
  reportId: string,
  items: Array<{ text: string }>,
): Array<ReviewRow & { text: string }> {
  const saved = reviewsOf(reportId);
  return items.map((it) => {
    const key = claimKey(it.text);
    const hit = saved.get(key);
    return {
      ...(hit ?? { claimKey: key, verdict: 'unreviewed' as ReviewVerdict, note: '', updatedAt: null }),
      claimKey: key,
      text: it.text,
    };
  });
}

/**
 * 写入一条复核结论（upsert）。
 *
 * 返回值语义：
 *   { ok: true }           写入成功
 *   { ok: false, code }    参数越界（由路由转 400）
 */
export type UpsertResult = { ok: true } | { ok: false; code: 'E_VERDICT' | 'E_KEY'; message: string };

export function upsertReview(
  reportId: string,
  claimKeyInput: unknown,
  verdictInput: unknown,
  noteInput: unknown,
): UpsertResult {
  const key = typeof claimKeyInput === 'string' ? claimKeyInput.trim() : '';
  if (key.length === 0) {
    return { ok: false, code: 'E_KEY', message: '缺少 claimKey。' };
  }
  if (!isVerdict(verdictInput)) {
    return {
      ok: false,
      code: 'E_VERDICT',
      message: `verdict 只接受 ${REVIEW_VERDICTS.join(' / ')}，收到「${String(verdictInput)}」。`,
    };
  }
  const note = cleanNote(noteInput);
  q.run(
    `insert into report_reviews(report_id, claim_key, verdict, note, updated_at)
     values(?,?,?,?,?)
     on conflict(report_id, claim_key) do update set
       verdict = excluded.verdict, note = excluded.note, updated_at = excluded.updated_at`,
    reportId,
    key,
    verdictInput,
    note,
    new Date().toISOString(),
  );
  return { ok: true };
}
