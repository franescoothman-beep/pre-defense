// lib/history.ts —— 质询记录（只读聚合）
//
// 【它解决什么】报告、进行中的会话都已经落库，但用户关掉页面后没有任何地方能找回来。
// 这里只把「已经存在的记录」整理成可扫读的清单：不调模型、不重新抽 claims、不改分。
// 总分直接读已保存报告（material_risk / performance 快照），避免历史记录随材料重抽而漂移。
//
// 【两条不能混的线】
// - 材料风险越高越危险；临场表现越高越好 —— 字段分开、方向分开。
// - drill 是同一份材料的回答练习，不显示风险分差（C17）；只有 revise 才显示风险前后变化。

import { claimKey, overallOfCells, overallScoreOf, reportPayloadOf } from './report';
import type { RiskCell } from './report';

export type HistoryMode = 'quick' | 'full' | 'revise' | 'drill' | 'unknown';

export const HISTORY_MODE_LABEL: Record<HistoryMode, string> = {
  quick: '快速评审',
  full: '完整评审',
  revise: '改后重审',
  drill: '同材料复练',
  unknown: '质询',
};

export type HistoryDelta = {
  kind: 'revise' | 'drill';
  prevRisk: number | null;
  nowRisk: number | null;
  /** 只在 kind=revise 且两侧都有分时有值；负值 = 材料风险下降 */
  riskChange: number | null;
  removedTotal: number;
  reviewable?: number;
  reviewed: number;
  added: number;
};

export type HistoryItem = {
  id: string;
  docId: string | null;
  docName: string;
  mode: HistoryMode;
  state: string;
  startedAt: string;
  endedAt: string | null;
  reportId: string | null;
  /** 材料风险总分（越高越危险），来自落库报告格子的加权；未出报告/全无有效分 → null */
  risk: number | null;
  /** 临场表现总分（越高越好），来自落库报告；未出报告/全无有效分 → null */
  performance: number | null;
  delta: HistoryDelta | null;
};

type Row = Record<string, unknown>;

function finiteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function nonNegInt(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function modeOf(v: unknown): HistoryMode {
  return v === 'quick' || v === 'full' || v === 'revise' || v === 'drill' ? v : 'unknown';
}

/** 把落库 JSON 的四个风险格子清洗成 overallOfCells 能安全读取的形状。
 *  坏字段按缺失处理；没有有效格子就返回 null（显示未出分，不是 0 分）。 */
function riskOverallOf(raw: unknown): number | null {
  if (!Array.isArray(raw)) return null;
  const cells: RiskCell[] = [];
  for (const it of raw) {
    if (!it || typeof it !== 'object') continue;
    const r = it as Row;
    const score = finiteNumber(r.risk_score);
    if (score === null) continue;
    const claims = nonNegInt(r.claims);
    const scored = finiteNumber(r.scored);
    cells.push({
      dimension: String(r.dimension ?? '') as RiskCell['dimension'],
      risk_score: score,
      claims,
      absence: nonNegInt(r.absence),
      ...(scored === null ? {} : { scored, pending: nonNegInt(r.pending) }),
    });
  }
  return cells.length ? overallOfCells(cells) : null;
}

function performanceOverallOf(raw: unknown): number | null {
  if (!Array.isArray(raw)) return null;
  const rows = raw
    .filter((it): it is Row => !!it && typeof it === 'object')
    .map((r) => ({ score: finiteNumber(r.score) }));
  return overallScoreOf(rows);
}

function deltaOf(payload: ReturnType<typeof reportPayloadOf>, reviewedRaw: unknown): HistoryDelta | null {
  const d = payload.delta as Row | null;
  if (!d || typeof d !== 'object') return null;
  if (d.kind !== 'revise' && d.kind !== 'drill') return null;

  if (d.kind === 'drill') {
    // C17：同一份材料只练回答，根本没有可比较的材料风险差；即使旧数据混入也一律不读。
    return { kind: 'drill', prevRisk: null, nowRisk: null, riskChange: null, removedTotal: 0, reviewed: 0, added: 0 };
  }

  const caliberMismatch = d.caliberMismatch === true;
  const prev = finiteNumber(d.prevOverall);
  const now = finiteNumber(d.nowOverall);
  const claims = d.claims && typeof d.claims === 'object' ? (d.claims as Row) : {};
  const removed = Array.isArray(claims.removed) ? claims.removed.length : null;
  const removedDeclared = finiteNumber(claims.removedTotal);
  const removedTotal = removedDeclared !== null ? Math.max(0, Math.floor(removedDeclared)) : (removed ?? 0);
  const addedDeclared = finiteNumber(claims.addedTotal);
  const added = addedDeclared !== null ? Math.max(0, Math.floor(addedDeclared)) : (Array.isArray(claims.added) ? claims.added.length : 0);
  // 报告仅保存展示的条目。同一复核键只接受一份结论。
  const keys = new Set<string>();
  if (Array.isArray(claims.removed)) {
    for (const item of claims.removed) {
      if (typeof item?.text === 'string') keys.add(claimKey(item.text));
    }
  }
  keys.delete('');
  const reviewable = keys.size;
  const reviewed = Math.min(reviewable, nonNegInt(reviewedRaw));

  return {
    kind: 'revise',
    // 跨计分口径的旧报告：分差不是「材料变好」，宁可不显示。
    prevRisk: caliberMismatch ? null : prev,
    nowRisk: caliberMismatch ? null : now,
    riskChange: !caliberMismatch && prev !== null && now !== null ? now - prev : null,
    removedTotal,
    reviewable,
    reviewed,
    added,
  };
}

/** 落库行（sessions ⟕ documents ⟕ reports + 已复核计数）→ 可展示的只读记录。
 *  输入顺序即输出顺序（由 API 的 order by 负责最新在前），不在这里偷偷重排。 */
export function historyItemsOf(rows: Row[]): HistoryItem[] {
  const out: HistoryItem[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || row.session_id === null || row.session_id === undefined) continue;
    const id = String(row.session_id);
    const hasReport = row.report_id !== null && row.report_id !== undefined;
    const payload = hasReport
      ? reportPayloadOf(
          {
            material_risk: row.material_risk,
            performance: row.performance,
            coverage: row.coverage,
            high_risk: row.high_risk,
            advice: row.advice,
            delta: row.delta,
            created_at: row.report_created_at,
          },
          id,
        )
      : null;
    out.push({
      id,
      docId: row.doc_id === null || row.doc_id === undefined ? null : String(row.doc_id),
      docName: String(row.doc_name ?? '未命名材料'),
      mode: modeOf(row.mode),
      state: String(row.state ?? ''),
      startedAt: String(row.started_at ?? ''),
      endedAt: row.ended_at === null || row.ended_at === undefined ? null : String(row.ended_at),
      reportId: hasReport ? String(row.report_id) : null,
      risk: payload ? riskOverallOf(payload.material_risk) : null,
      performance: payload ? performanceOverallOf(payload.performance) : null,
      delta: payload ? deltaOf(payload, row.reviewed_count) : null,
    });
  }
  return out;
}
