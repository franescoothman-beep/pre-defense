// app/report/[id]/page.tsx —— 答辩风险报告（方向 E：朱批 · 多材质）
//
// 【这一页是什么】
// 一场质询结束后唯一的落地页。它必须回答三个问题，且三个都不许靠"看起来完成"糊过去：
//   ① 我的材料有什么洞 —— 质询风险看板（3 评委 × 4 维）+ 左栏材料风险
//   ② 我今天答得怎么样 —— 右栏临场表现（越大越好，与左侧完全不同的色阶）
//   ③ 下一步怎么办 —— 两条复练路径（改材料重审 / 再练一遍回答）
//
// 【极性铁律（C14）】risk_score 越大越糟 / performance.score 越大越好。
// 两种数字**不共名字、不共颜色映射**：risk 高=朱红，perf 高=竹青。
//
// 【C17】risk 分差只在 revise 存在；drill 只比 performance。
// drill 报告里**绝不出现风险分差**——材料一个字没改，风险分差恒等于 0，
// 那个 "−0" 会被读成"系统坏了"。
//
// 【安全】所有模型输出按纯文本渲染，绝不 dangerouslySetInnerHTML（S3）。

'use client';

import { useCallback, useEffect, useState } from 'react';
import { Compare } from './Compare';
import { Practice } from './Practice';
import type { Change } from '@/lib/passages';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { exportFilenameOf, reportToMarkdown } from '@/lib/report-export';
import './report.css';

type Dim = 'logic' | 'evidence' | 'depth' | 'expression';

type Locator = {
  blockIdx: number;
  page: number | null;
  section: string | null;
  quote: string;
  kind: 'quote' | 'absence';
  scope?: string;
  verified?: 0 | 1 | null;
};

type MaterialRisk = {
  dimension: Dim;
  label: string;
  risk_score: number | null;
  claims: number;
  absence: number;
  /** 计分条数（v2a）。旧报告没有这个字段 */
  scored?: number;
  /** 待核验条数（v2a）。旧报告没有这个字段 */
  pending?: number;
  covered: boolean;
  /** 这一维有没有已核验结论（= 有分数），与 covered（有没有质疑点）是两件事 */
  scoredCovered?: boolean;
  askedInSession?: boolean;
  comment: string;
  locators: Locator[];
};

type Performance = {
  dimension: Dim;
  label: string;
  score: number | null;
  comment: string;
  covered: boolean;
};

type HighRisk = {
  claimId: string;
  dimension: string;
  risk: number;
  /** 1 已核验 / 0 未通过逐字机检 / null absence */
  verified?: 0 | 1 | null;
  /** 'quote' | 'absence'：决定深链文案是「查看原文」还是「看缺在哪」 */
  locatorKind?: string;
  /** absence 的检索范围 */
  scope?: string | null;
  scopeValid?: boolean;
  actionable: boolean;
  question?: string;
  why?: string;
  suggestion?: string;
  quote?: string;
  section?: string | null;
  page?: number | null;
  blockIdx?: number;
  text?: string;
};

type Coverage = {
  risk: { covered: number; total: number };
  perf: { covered: number; total: number };
  note: string;
  askedDimensions?: string[];
  absentDimensions?: string[];
};

type Trajectory = {
  turnId: string;
  gaps?: string[];
  seq: number;
  round: number;
  kind: string;
  personaName: string;
  dimension: Dim | null;
  question: string;
  answer: string | null;
  score: number | null;
  verifiedOk: number | null;
  claimId: string | null;
  blockIdx: number | null;
  page: number | null;
  section: string | null;
  quote: string;
  locatorKind: string | null;
};

/** 看板一行 = 一类质疑；行头标出占这一席的评委 */
type BoardRow = {
  type: string;
  label: string;
  judgeName: string | null;
  judgeId: string | null;
  total: number;
  cells: Array<{
    dimension: Dim;
    label: string;
    count: number;
    risk_score: number | null;
    absence: number;
    asked: number;
    askedByJudge: number;
  }>;
};

type DeltaRow = { dimension: Dim; prev: number; now: number; dir: -1 | 0 | 1 };

type ClaimDiff = {
  prevTotal: number;
  nowTotal: number;
  kept: number;
  added: Array<{ text: string; dimension: string; risk: number }>;
  removed: Array<{ text: string; dimension: string; risk: number }>;
  riskUp: Array<{ text: string; prevRisk: number; nowRisk: number }>;
  riskDown: Array<{ text: string; prevRisk: number; nowRisk: number }>;
  absenceFilled: number;
  absenceIntroduced: number;
  /**
   * 【2026-12-13 W4】上面四个数组都被截断过（默认 5 条），这些才是**真实总数**。
   * 页面必须写「共 N 条 · 只列前 M 条」——拿数组长度当总数就是在陈述错误的数字。
   * 旧报告没有这些字段，读侧退回数组长度（读数不变，只是不自证）。
   */
  addedTotal?: number;
  removedTotal?: number;
  riskUpTotal?: number;
  riskDownTotal?: number;
};

type Delta = {
  kind: 'drill' | 'revise';
  risk: DeltaRow[];
  perf: DeltaRow[];
  claims?: ClaimDiff;
  /** 上一场报告是 v1 口径：跨口径不给风险分差 */
  caliberMismatch?: boolean;
  /** 改前 / 改后全场材料风险（后端算好落库，页面不重算） */
  prevOverall?: number | null;
  nowOverall?: number | null;
  /** 两侧都有有效分数的维度数 / 其中真的变了的维度数 */
  comparable?: number;
  changed?: number;
};

/**
 * 人工复核结论（W4-C）。
 * 三态 + 未复核默认值；**默认必须是「未复核」**，不许预勾「已解决」——
 * 系统只能说"这一轮没再抽到这条"，说"你修好了"要有人的判断。
 */
type ReviewVerdict = 'solved' | 'partial' | 'open' | 'unreviewed';

type ReviewRow = {
  claimKey: string;
  verdict: ReviewVerdict;
  note: string;
  updatedAt: string | null;
  text?: string;
};

const REVIEW_LABEL: Record<ReviewVerdict, string> = {
  solved: '已解决',
  partial: '部分解决',
  open: '仍未解决',
  unreviewed: '未复核',
};

const REVIEW_ORDER: ReviewVerdict[] = ['unreviewed', 'solved', 'partial', 'open'];

type ReportResp = {
  ok?: boolean;
  code?: string;
  message?: string;
  reportId?: string;
  degraded?: boolean;
  material_risk?: MaterialRisk[];
  performance?: Performance[];
  coverage?: Coverage | null;
  high_risk?: HighRisk[];
  advice?: string;
  delta?: Delta | null;
  context?: {
    sessionId: string;
    docId: string;
    docName: string;
    mode: string;
    modeLabel: string;
    state: string;
    endedAt: string | null;
    judgeCount: number;
    mains: number;
    mainsPlanned: number;
    personas: Array<{ id: string; name: string; role: string; dimension: Dim }>;
    trajectory: Trajectory[];
    changes?: Change[] | null;
    drillFrom: string | null;
    board: BoardRow[];
    overallRisk: number | null;
    overallPerf: number | null;
    /** 「计分 N / 待核验 M」的唯一来源；caliber 判定旧报告口径 */
    totals?: { scored: number; pending: number; caliber: 'v1' | 'v2-verified-only' | 'v3-scope-checked' };
    mock: boolean | null;
    reportSource?: 'mock' | 'real' | 'template' | 'unknown';
    /**
     * 人工复核结论（W4-C）。只包含「本次未再检出」那一组的条目；
     * 没写过行的条目由服务端补成 unreviewed，页面据此渲染四态开关的初始位置。
     */
    reviews?: ReviewRow[];
  } | null;
};

/** 被点开的那一条引用（用于在报告里就地展示被引用的原句） */
type OpenedCite = {
  blockIdx: number;
  page: number | null;
  section: string | null;
  quote: string;
  kind: 'quote' | 'absence';
  scope?: string;
  verified?: 0 | 1 | null;
};

export default function ReportPage({ params }: { params: Promise<{ id: string }> }) {
  const router = useRouter();
  const [id, setId] = useState<string | null>(null);
  const [data, setData] = useState<ReportResp | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /** 展开原文的那一条（点引用卡片时打开） */
  const [opened, setOpened] = useState<OpenedCite | null>(null);
  /** 复练开场中（drill 需要先建一场新会话） */
  const [starting, setStarting] = useState(false);
  const [startErr, setStartErr] = useState<string | null>(null);
  /** 导出 Markdown：重新读取一次已保存报告，确保人工复核采用服务端最新结论。 */
  const [exporting, setExporting] = useState(false);
  const [exportState, setExportState] = useState<{ text: string; error?: boolean } | null>(null);

  useEffect(() => {
    let alive = true;
    params.then(({ id: rid }) => {
      if (alive) setId(rid);
    });
    return () => {
      alive = false;
    };
  }, [params]);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    setLoading(true);
    fetch(`/api/reports/${id}`)
      .then(async (r) => {
        const j = (await r.json()) as ReportResp;
        if (!r.ok || j.ok === false) throw new Error(j.message ?? `读取失败（${r.status}）`);
        return j;
      })
      .then((j) => {
        if (alive) {
          setData(j);
          setLoading(false);
        }
      })
      .catch((e: Error) => {
        if (alive) {
          setError(e.message);
          setLoading(false);
        }
      });
    return () => {
      alive = false;
    };
  }, [id]);

  /**
   * 点开一条 quote 出处。
   *
   * 打开的是**被引用的那一句**与它在原文里的位置（BLOCK / P / §）。
   * absence 型没有原句可引，所以不可点开——不给"点了会有什么"的假暗示。
   */
  const openSource = (l: Locator) => {
    setOpened({
      blockIdx: l.blockIdx,
      page: l.page,
      section: l.section,
      quote: l.quote,
      kind: l.kind,
      scope: l.scope,
      verified: l.verified,
    });
  };

  /**
   * 再练一遍回答（drill）。
   *
   * 【为什么是新建一场而不是重放这一场】drill 的语义是"同一个材料、换一次答"，
   * 必须有一份新的 turns 才能比较临场表现；在旧会话上重答会污染那份已经作为证据的报告。
   * drillFrom 指回本场，报告页才知道要比对谁。
   */
  const startDrill = async () => {
    const ctx = data?.context;
    if (!ctx) return;
    setStarting(true);
    setStartErr(null);
    try {
      const r = await fetch('/api/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ docId: ctx.docId, mode: 'drill', drillFrom: ctx.sessionId }),
      });
      const j = await r.json();
      if (!j.ok || !j.sessionId) {
        setStartErr(j.message ?? `开不了场（${r.status}）`);
        return;
      }
      router.push(`/session/${j.sessionId}`);
    } catch {
      setStartErr('网络中断，没能开场。请重试。');
    } finally {
      setStarting(false);
    }
  };

  /**
   * 导出 Markdown。
   *
   * 【为什么导出前再读一次】复核结论保存后，页面里的 DeltaBlock 是局部状态；
   * 重新 GET 同一份已保存报告，就能拿到服务端最新 reviews，同时不改写任何分数。
   * 【安全】模型文本在 reportToMarkdown 中按纯文本转义；这里只生成静态 .md 下载。
   */
  const exportMarkdown = async () => {
    if (!id || exporting) return;
    setExporting(true);
    setExportState(null);
    try {
      const r = await fetch(`/api/reports/${id}`, { cache: 'no-store' });
      const j = (await r.json()) as ReportResp;
      if (!r.ok || j.ok === false) throw new Error(j.message ?? `导出失败（${r.status}）`);
      const md = reportToMarkdown(j, {
        exportedAt: new Date().toISOString(),
        origin: window.location.origin,
      });
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = exportFilenameOf(j);
      a.style.display = 'none';
      document.body.appendChild(a);
      try {
        a.click();
      } finally {
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 0);
      }
      setExportState({ text: '已下载 Markdown' });
    } catch (e) {
      setExportState({ text: `导出失败：${(e as Error).message}`, error: true });
    } finally {
      setExporting(false);
    }
  };

  if (loading) {
    return (
      <main className="report-shell">
        <div className="report-placeholder">正在读取报告…</div>
      </main>
    );
  }

  if (error || !data) {
    return (
      <main className="report-shell">
        <div className="report-placeholder">
          <h2>报告打不开</h2>
          <p>{error ?? '没有数据'}</p>
          <p className="report-note">若你还没结束本场，请在聊天页点「结束并出报告」。</p>
          <p className="report-note">
            <Link className="report-inline-link" href="/history">← 返回质询记录</Link>
            <span aria-hidden="true">　·　</span>
            <Link className="report-inline-link" href="/">回到首页</Link>
          </p>
        </div>
      </main>
    );
  }

  const ctx = data.context;
  const risk = data.material_risk ?? [];
  const perf = data.performance ?? [];
  const high = data.high_risk ?? [];
  const board = ctx?.board ?? [];
  const delta = data.delta ?? null;
  const totalClaims = risk.reduce((s, r) => s + r.claims, 0);
  // 「计分 N 条 / 待核验 M 条」：v2a 之后条数有两种口径，必须同时摆出来。
  // 旧报告没有 scored/pending，退回 claims 兜底，此时不显示"待核验"（没有可信数据就不猜）。
  const totals = ctx?.totals ?? null;
  const pendingCount = totals?.pending ?? 0;
  const perfCovered = perf.filter((p) => p.score !== null).length;
  const empty = risk.length === 0 && perf.length === 0;

  return (
    <>
      {/* ── 深墨封面带：全站唯一的深色块，报告的身份 ── */}
      <header className="report-cover">
        <div className="report-cover-inner">
          <div className="report-cover-row">
            <div>
              <span className="report-kicker">
                {ctx?.mode === 'revise' ? '改后重审 · 答辩风险报告' : ctx?.mode === 'drill' ? '复练 · 临场表现报告' : '答辩风险报告'}
              </span>
              <h1 className="report-title">{ctx?.docName ?? '材料'}</h1>
              <div className="report-meta">
                <span>{ctx?.modeLabel ?? ''}</span>
                <span>报告评语 · {ctx?.mock ? 'MOCK 固定回放' : ctx?.mock === false ? '实时模型' : ctx?.reportSource === 'template' ? '本地模板' : '来源未记录'}</span>
                {ctx ? (
                  <span>
                    主问 {ctx.mains} / {ctx.mainsPlanned} · 评委 {ctx.judgeCount} 位
                  </span>
                ) : null}
                {ctx?.endedAt ? <span>{fmtTime(ctx.endedAt)}</span> : null}
                <Link className="report-nav-link" href="/history">质询记录</Link>
                <Link className="report-nav-link" href="/">首页</Link>
                {ctx?.changes && <a className="report-nav-link" href="#comparison">证据对照</a>}
                {ctx?.trajectory.some(t=>t.score!=null && t.answer?.trim() && t.question.trim()) &&
                  <a className="report-nav-link" href="#practice">针对性练习</a>}
                <button
                  className="report-export-btn"
                  type="button"
                  onClick={() => void exportMarkdown()}
                  disabled={exporting}
                  title="把这份已保存的报告导出为可离线阅读的 Markdown；不重新判分"
                >
                  {exporting ? '正在整理…' : '导出 Markdown'}
                </button>
                {exportState ? (
                  <span
                    role={exportState.error ? 'alert' : 'status'}
                    className={`report-export-status${exportState.error ? ' is-error' : ''}`}
                  >
                    {exportState.text}
                  </span>
                ) : null}
                {data.degraded ? (
                  <span className="report-degraded">报告模型调用失败，本文由服务端聚合与模板生成</span>
                ) : null}
              </div>
            </div>
            {/*
              朱印：全场材料风险。
              分数由质疑点聚合（服务端），这里只是放大显示——不放任何模型措辞。
            */}
            <div className="report-stamp" aria-label="材料风险总分">
              <span className="stamp-num">{ctx?.overallRisk ?? '—'}</span>
              <span className="stamp-cap">材料风险 / 100</span>
            </div>
          </div>
        </div>
      </header>

      <main className="report-shell">
        {empty ? (
          <div className="report-placeholder">
            <h2>这份报告没有数据</h2>
            <p>本场没有任何问答记录，也没有抽到质疑点，因此无法给出风险与表现评估。</p>
            <p className="report-note">回到材料页重新抽取质疑点后再开一场。</p>
          </div>
        ) : null}

        {/* 覆盖缺口：quick 档只问 3 问，必然覆盖不满 4 维 —— 必须如实写，
            且要写成"档位选择的结果 + 下一步能怎么补"，不能写成"系统漏做" */}
        {data.coverage ? (
          <div className="report-coverage">
            <b>{data.coverage.note}</b>
            {data.coverage.absentDimensions && data.coverage.absentDimensions.length > 0 ? (
              <span>
                · 本场未覆盖：{data.coverage.absentDimensions.map((d) => DIM_CN[d as Dim] ?? d).join('、')}
                （材料里没有该维度的质疑点，或本场轮次没排到）
                {ctx?.mode === 'quick' || ctx?.mode === 'drill' ? ' · 完整评审请切 full 档' : ''}
              </span>
            ) : null}
          </div>
        ) : null}

        {/* ── 第一屏摘要：风险分（封面朱印已有）→ 四维 → 最危险的两条 ──
         *
         * 为什么要有这一块：125% 真实视口只有 1365×783，而整页内容 2998px，
         * 不删内容就装不进一屏。所以这一页的验收目标是
         * **"风险分 + 四维 + 前两条高风险在第一屏内可见"**，不是"整页一屏"。
         *
         * 摘要不是重复：它只回答"哪一维最危险、最危险的两条是什么"，
         * "为什么危险 / 怎么改 / 原文在哪"全留在下面的明细里，一条没少。
         */}
        {risk.length > 0 || high.length > 0 ? (
          <section className="report-glance" aria-label="一眼看完">
            <div className="glance-dims">
              {risk.map((r) => {
                const cls = r.risk_score === null ? '' : riskLevelCss(r.risk_score);
                return (
                  <a
                    key={r.dimension}
                    className={`glance-dim${cls}`}
                    href={ctx ? `/doc/${ctx.docId}?dim=${r.dimension}` : '#'}
                    title={
                      r.risk_score === null
                        ? `${r.label}：材料里没有这一维的质疑点`
                        : `${r.label}：聚合风险 ${r.risk_score}，${r.claims} 条质疑点`
                    }
                  >
                    <span className="gd-name">{r.label}</span>
                    <span className="gd-score">{r.risk_score ?? '—'}</span>
                    <span className="gd-bar" aria-hidden="true">
                      <i style={{ width: `${r.risk_score ?? 0}%` }} />
                    </span>
                    <span className="gd-n">
                      {/*
                        三种状态必须写清，否则读者会把"没问"读成"没问题"：
                          · 没条目            → 材料无此维
                          · 有条目但无已核验  → 未核验（不能写成 0 分，也不能写成未覆盖）
                          · 有分数            → N 条（其中待核验 M 条单列）
                      */}
                      {r.claims === 0
                        ? '材料无此维'
                        : r.risk_score === null
                          ? `${r.claims} 条 · 均未核验`
                          : `${r.scored ?? r.claims} 条${(r.pending ?? 0) > 0 ? ` · 待核验 ${r.pending}` : ''}${
                              r.absence > 0 ? ` · 缺 ${r.absence}` : ''
                            }`}
                    </span>
                  </a>
                );
              })}
            </div>

            <ol className="glance-high">
              {high.slice(0, 2).map((h, i) => (
                <li key={h.claimId}>
                  <b className="gh-rank">{String(i + 1).padStart(2, '0')}</b>
                  <span className="gh-dim">{DIM_CN[h.dimension as Dim] ?? h.dimension}</span>
                  <span className="gh-risk">风险 {h.risk}/5</span>
                  {/*
                    【为什么这里必须标出校验状态】首屏是"看一眼就知道该干嘛"的地方。
                    一条未通过逐字机检的条目，它的"风险 5/5"可能来自模型看错原文——
                    不标注就等于把不可核实结论当成已证实结论推到最前面。
                  */}
                  {h.verified === 0 || h.scopeValid === false ? <span className="gh-badge">待核验</span> : null}
                  <p className="gh-text">{h.text ?? ''}</p>
                  {/*
                    C1 深链：跳到质疑点页并定位到这一条。
                    dim 是收窄用途（复用已有的筛选器），claim 是定位键，
                    hash 只是可复制/可后退的可读冗余。
                    absence 没有原文可引，文案改成「看缺在哪」——不给"高亮命中"的假暗示。
                  */}
                  {ctx ? (
                    <a
                      className="gh-link"
                      href={`/doc/${ctx.docId}?dim=${h.dimension}&claim=${h.claimId}#claim-${h.claimId}`}
                      title={
                        h.locatorKind === 'absence'
                          ? `声明范围 ${h.scope ?? h.section ?? '未标注'}，没有可引用的句子`
                          : '跳到原文页并展开这一句'
                      }
                    >
                      {h.locatorKind === 'absence' ? '看缺在哪 →' : '查看原文 →'}
                    </a>
                  ) : null}
                </li>
              ))}
              {high.length > 2 ? (
                <p className="glance-more">
                  另有 {high.length - 2} 条高风险 · 往下滑看全部与改法
                </p>
              ) : null}
            </ol>

            {/*
              ── 优先复核卡（S3-5，跨两列） ──
              首屏回答"哪两条最危险"之后，还要回答"那我现在该干嘛"。
              卡内只放模型给的三样（为何值得核查 / 下一步）+ 校验状态 + 查看原文，
              **不复述 text**——上面两条 li 已经说过了，再说一遍只是把首屏撑高。
            */}
            <PriorityReviewCard high={high} docId={ctx?.docId ?? null} onOpen={openSource} />
          </section>
        ) : null}

        {/* ── 审议轨迹（紧凑条）：谁在第几轮、给了几分 ── */}
        {ctx && ctx.trajectory.length > 0 ? (
          <section className="trace-strip" aria-label="审议轨迹">
            <span className="trace-lb">审议轨迹</span>
            {ctx.trajectory.map((t) => (
              <span key={t.turnId} className="trace-node" title={`${t.personaName}：${t.question}`}>
                <i className={t.score === null ? '' : scoreDotCss(t.score)} />
                <span className="trace-r">
                  {t.kind === 'followup' ? '追' : 'R'}
                  {t.seq}
                </span>
                <span className="trace-s">{t.score === null ? '—' : t.score}</span>
              </span>
            ))}
          </section>
        ) : null}

        {/* ── 质询风险看板：3 评委 × 4 维 ── */}
        {board.length > 0 ? (
          <section className="board" aria-label="质询风险看板">
            <div className="board-hd">
              <h2 className="report-col-title">
                质询风险看板
                <span className="report-polarity">满分 100 · 越高越危险</span>
              </h2>
              <p className="board-legend">
                <span className="legend-r">■ 红色 = 高风险</span>
                <span className="legend-g">■ 绿色 = 已安全</span>
                <span className="legend-x">点击任意格子 → 跳到这一类质疑点清单</span>
              </p>
            </div>
            <table className="board-t">
              <thead>
                <tr>
                  <th className="board-lead">评委 / 维度</th>
                  {DIMS.map((d) => (
                    <th key={d}>
                      <i className="board-sq" style={{ background: `var(--dim-${d})` }} />
                      {DIM_CN[d]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {board.map((row) => (
                  <tr key={row.type}>
                    <th className="board-rowhd">
                      <b>{row.label}</b>
                      <span className="board-judge">{row.judgeName ?? '本场无此席位'}</span>
                      <span className="board-total">{row.total} 条</span>
                    </th>
                    {row.cells.map((cell) => (
                      <td key={`${row.type}-${cell.dimension}`}>
                        {cell.count === 0 ? (
                          // 材料里真的没有这一类：显示「—」，不给可点暗示
                          <span className="cell-empty" title="这一类质疑在材料里没有出现">
                            —
                          </span>
                        ) : (
                          <a
                            className="board-cell"
                            href={
                              ctx
                                ? `/doc/${ctx.docId}?dim=${cell.dimension}&type=${row.type}`
                                : '#'
                            }
                            title={`${row.label} · ${DIM_CN[cell.dimension]}：${cell.count} 条质疑点，聚合风险 ${cell.risk_score ?? '—'}${
                              cell.asked > 0
                                ? `，本场问过 ${cell.asked} 条${
                                    cell.askedByJudge > 0
                                      ? `（${row.judgeName ?? '评委'} 本人追问 ${cell.askedByJudge} 条）`
                                      : '（均由其他评委问到）'
                                  }`
                                : '，本场未问到'
                            }`}
                          >
                            <span className={`cellv${riskLevelCss(cell.risk_score ?? 0)}`}>
                              {cell.risk_score ?? '—'}
                            </span>
                            <span className="cellbar" aria-hidden="true">
                              <i
                                className={riskLevelCss(cell.risk_score ?? 0)}
                                style={{ width: `${cell.risk_score ?? 0}%` }}
                              />
                            </span>
                            <span className="cellmeta">
                              {cell.count} 条
                              {/* 「本人问过」= 指令包要求的"该评委提出的 claim 数"；
                                  与「全场问过」分开——depth 席位的评委可能追问 evidence 维的 claim */}
                              {cell.askedByJudge > 0 ? (
                                <b className="cell-asked">{cell.askedByJudge} 问</b>
                              ) : cell.asked > 0 ? (
                                <span className="cell-asked-others">他席问过</span>
                              ) : null}
                              {cell.absence > 0 ? ` · 缺 ${cell.absence}` : ''}
                            </span>
                          </a>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ) : null}

        {/* ── 二练对比：revise 比风险 / drill 比表现（C17）── */}
        {ctx?.changes && <Compare rows={ctx.changes} />}
        {delta ? (
          <DeltaBlock
            delta={delta}
            prevId={ctx?.drillFrom ?? null}
            reportId={id ?? ''}
            initialReviews={ctx?.reviews ?? []}
          />
        ) : null}

        {ctx && <Practice key={ctx.sessionId} turns={ctx.trajectory} demo={ctx.reportSource==='mock'} />}
        <div className="report-cols">
          {/* ── 左栏：材料风险（risk_score 越大越糟） ── */}
          <section className="report-col" aria-label="材料风险">
            <h2 className="report-col-title">
              材料风险
              <span className="report-polarity">越大越危险</span>
            </h2>
            <div className="col-big">
              <span className={`big-num${riskLevelCss(ctx?.overallRisk ?? 0)}`}>
                {ctx?.overallRisk ?? '—'}
              </span>
              <span className="big-note">
                {/*
                  【计数条】v2a 之后"共几条质疑点"不足以解释这个分数：
                  未核验的引文不进分子分母。只写总数会让读者以为
                  "20 条质疑点只算出 75 分"，而真相可能是其中 6 条没通过机检、根本没计分。
                  所以这里同时给三个数字，且当 pending=0 时只留前两个（不制造无意义的 0）。
                */}
                {totals
                  ? `计分 ${totals.scored} 条${pendingCount > 0 ? ` · 待核验 ${pendingCount} 条` : ''} · 共 ${totalClaims} 条质疑点`
                  : `${totalClaims} 条质疑点聚合`}
                {' · 衡量材料，不衡量你'}
              </span>
            </div>

            {risk.map((r) => (
              <article key={r.dimension} className="risk-card">
                <div className="risk-card-head">
                  <span className="risk-dim">{r.label}</span>
                  {r.risk_score === null && r.claims === 0 ? (
                    <span className="risk-uncovered">材料无此维</span>
                  ) : r.risk_score === null ? (
                    /*
                      这一支是 v2a 新增的第四种状态：「有条目，但没有一条已核验」。
                      它与"材料无此维"完全不同——材料里确实有质疑点，只是引文没过逐字机检。
                      写成"未覆盖"会让用户以为材料干净，恰恰掩盖了最该人工复核的那些条目。
                    */
                    <span className="risk-unscored" title="有条目，但本次没有可计分的引文或缺失范围">
                      未出分 · {r.claims} 条未核验
                    </span>
                  ) : (
                    <>
                      <b className={`risk-score${riskLevelCss(r.risk_score)}`}>{r.risk_score}</b>
                      <span className="risk-claims">
                        {r.scored ?? r.claims} 条计分
                        {(r.pending ?? 0) > 0 ? ` · ${r.pending} 条待核验` : ''}
                        {r.absence > 0 ? ` · ${r.absence} 条可补` : ''}
                      </span>
                    </>
                  )}
                </div>
                {/*
                  两个"未覆盖"是不同的事，必须分开标注：
                    · risk_score === null  → 材料本身没有这一维的质疑点（改不了，只能换材料）
                    · askedInSession === false → 本场没轮到这一维（切 full 档可以覆盖到）
                  混成一句话会让用户不知道该怎么办。
                */}
                {r.risk_score !== null && r.askedInSession === false ? (
                  <p className="risk-unasked">本场未问到这一维 · 切 full 档可覆盖</p>
                ) : null}
                {/*
                  未核验条目的专用提示：它是"可行动"的。
                  风险分缺席不代表这条质疑不成立，只代表它没进这次的分母——
                  用户能做的是回头核对原文那一句，这句话必须显式说出来。
                */}
                {r.risk_score === null && r.claims > 0 ? (
                  <p className="risk-unscored-note">
                    未核验不等于零风险：这些质疑点的引文或检索范围未通过校验，
                    可能是模型看错了原文，也可能是原文措辞有出入。请点开原文人工核对。
                  </p>
                ) : null}
                {r.risk_score !== null ? (
                  <div className="risk-bar" aria-hidden="true">
                    <i className={riskLevelCss(r.risk_score)} style={{ width: `${r.risk_score}%` }} />
                  </div>
                ) : null}
                <p className="risk-comment">{r.comment}</p>
                {r.locators.length > 0 ? (
                  <div className="risk-locators">
                    {r.locators.map((l, i) => (
                      <button
                        key={i}
                        type="button"
                        className={`locator-btn${l.kind === 'absence' ? ' is-absence' : ''}${
                          l.kind !== 'absence' && l.verified === 1 ? ' is-hit' : ''
                        }`}
                        disabled={l.kind === 'absence'}
                        onClick={() => {
                          if (l.kind === 'absence') return;
                          openSource(l);
                        }}
                        title={
                          l.kind === 'absence'
                            ? `查过 ${l.scope ?? l.section ?? '未标注'}，没有可引用的句子（不可点开）`
                            : `BLOCK ${l.blockIdx}${l.page !== null ? ` · P${l.page}` : ''}${l.verified === 1 ? ' · 逐字命中' : ' · 未命中'}`
                        }
                      >
                        {l.kind === 'absence'
                          ? `缺失 · ${l.scope ?? l.section ?? '未标注'}`
                          : `BLOCK ${l.blockIdx}${l.page !== null ? ` · P${l.page}` : ''}${l.verified === 1 ? ' ✓' : ''}`}
                      </button>
                    ))}
                  </div>
                ) : null}
              </article>
            ))}
          </section>

          {/* ── 右栏：临场表现（score 越大越好，颜色与左栏完全不同） ── */}
          <section className="report-col" aria-label="临场表现">
            <h2 className="report-col-title">
              临场表现
              <span className="report-polarity">越大越好</span>
            </h2>
            <div className="col-big">
              <span className="big-num is-good">{ctx?.overallPerf ?? '—'}</span>
              <span className="big-note">
                {perfCovered > 0 ? `本场问到 ${perfCovered} 维 · 衡量你的答，不衡量材料` : '本场没有问到任何维度'}
              </span>
            </div>

            {perf.map((p) => {
              /*
                每个维度下面那排小点 = **各评委在这个维度上的打分**（0–5 换算成百分比）。
                上面那个大数字是本维的**汇总分**（模型给），一个数字看不出分歧：
                三位评委给了 2/5、2/5、1/5 和三人齐给 2/5，汇总分可能一样，
                但前者说明这一维是真的不稳。散点把这件事摆出来，
                竖线把汇总分标在同一个轴上，两者的位置差就是"分歧有多大"。

                【为什么按评委聚合，而不是逐问画点】
                备赛计划的原话是"单评委分数不可信，三评委分布可信"——
                要看的是**评委之间**的差异。同一个评委在同一维上被追问两次会给两个分，
                逐问画点会让"一人给了两次 1 分"长得像"两位评委都给了 1 分"，
                正好把要看的东西糊掉。所以一评委一点，取该评委在本维的平均，
                点数（≤3）才是真正的评委数；hover 里仍然列出逐问原始分。
              */
              const byJudge = new Map<string, Array<{ score: number; seq: number; kind: string }>>();
              for (const t of ctx?.trajectory ?? []) {
                if (t.dimension !== p.dimension || t.score === null) continue;
                const list = byJudge.get(t.personaName) ?? [];
                list.push({ score: t.score, seq: t.seq, kind: t.kind });
                byJudge.set(t.personaName, list);
              }
              const dots = [...byJudge.entries()].map(([name, list]) => ({
                name,
                list,
                avg: list.reduce((s, x) => s + x.score, 0) / list.length,
              }));
              return (
                <article key={p.dimension} className="perf-card">
                  <div className="perf-head">
                    <span className="perf-dim">{p.label}</span>
                    {p.score === null ? (
                      <span className="perf-uncovered">本场未问到</span>
                    ) : (
                      <span className="perf-score">{p.score}</span>
                    )}
                  </div>
                  {p.score !== null ? (
                    <div className="perf-track" aria-hidden="true">
                      <i style={{ width: `${p.score}%` }} />
                    </div>
                  ) : null}
                  {dots.length > 0 ? (
                    <div className="perf-spread" aria-label={`${p.label}：各评委打分分布`}>
                      <div className="spread-axis">
                        {dots.map((d) => (
                          <i
                            key={d.name}
                            className={`spread-dot ${scoreDotCss(d.avg)}`}
                            style={{ left: `${scorePercent(d.avg)}%` }}
                            title={`${d.name}：${d.list
                              .map((x) => `${x.score}/5（第 ${x.seq} 问${x.kind === 'followup' ? ' · 追问' : ''}）`)
                              .join('、')}${
                              d.list.length > 1 ? ` → 该评委本维均值 ${d.avg.toFixed(1)}/5` : ''
                            }`}
                          />
                        ))}
                        {p.score !== null ? (
                          <i
                            className="spread-agg"
                            style={{ left: `${p.score}%` }}
                            title={`本维汇总 ${p.score}（模型给分，散点作参照）`}
                          />
                        ) : null}
                      </div>
                      <p className="spread-legend">
                        {dots.length} 位评委给分 · 竖线 = 本维汇总
                        {dots.length === 1 ? ' · 只有一位评委问过，看不出分歧' : ''}
                      </p>
                    </div>
                  ) : null}
                  {p.comment ? <p className="perf-comment">{p.comment}</p> : null}
                </article>
              );
            })}
          </section>
        </div>

        {/* 点开引用后就地展示「被引用的那一句」。这是个真实的打开：有原句、有位置、有机检结论。 */}
        {opened ? (
          <section className="report-opened" aria-label="被引用的原文">
            <div className="opened-head">
              <b>
                BLOCK {opened.blockIdx}
                {opened.page !== null ? ` · P${opened.page}` : ''}
              </b>
              {opened.section ? <span>· {opened.section}</span> : null}
              <span className={`opened-verified${opened.verified === 1 ? ' is-ok' : ''}`}>
                {opened.verified === 1 ? '✓ 逐字命中原文' : opened.verified === 0 ? '未命中原文' : '缺失类（无原句可引）'}
              </span>
              <button className="opened-close" type="button" onClick={() => setOpened(null)}>
                收起
              </button>
            </div>
            {opened.kind === 'absence' ? (
              <p className="opened-body is-absence">
                这是「该写没写」的质疑：查过 <b>{opened.scope ?? opened.section ?? '未标注'}</b>，
                原文里没有可引用的句子——所以要改材料，而不是改这一句。
              </p>
            ) : (
              // 动效账 #4「引用命中脉冲 320ms」：
              // 打开引用的那一拍，被引的那句做一次 320ms 的朱红脉冲——
              // 只在 verified === 1 时跑（没命中的句子没有"找到原文"这一拍可庆祝），
              // key 用 blockIdx 驱动，点另一格会重新跑一遍。
              <p className="opened-body" key={`${opened.blockIdx}-${opened.kind}`}>
                <span
                  className={`quote-cite${opened.verified === 1 ? ' is-hit' : ''}`}
                >
                  「{opened.quote}」
                </span>
              </p>
            )}
          </section>
        ) : null}

        {/* ── 高风险清单 ── */}
        {high.length > 0 ? (
          <section className="report-high" aria-label="最可能被追问崩的点">
            <h2 className="report-col-title">
              最可能被追问崩的点
              <span className="report-polarity">按危险程度排序</span>
            </h2>
            {high.map((h, i) => (
              <article key={h.claimId} className="high-item">
                <div className="high-head">
                  <b className="high-rank">{String(i + 1).padStart(2, '0')}</b>
                  <span className="high-dim">{DIM_CN[h.dimension as Dim] ?? h.dimension}</span>
                  <span className="high-risk">风险 {h.risk}/5</span>
                  {/*
                    【为什么不把未核验条目从高风险清单里删掉】
                    highRiskOf 的语义是"最可能被追问崩的点"，而未核验的引文恰恰最该人工复核——
                    它意味着模型可能看错了原文。把它藏起来，等于把"溯源可能失败"的风险一起藏起来，
                    与"每条结论都能追回原文"的主张正好相反。正确的处理是留着并显式标注。
                  */}
                  {h.verified === 0 || h.scopeValid === false ? (
                    <span className="high-unverified" title="请人工核对引文或检索范围">
                      未核验
                    </span>
                  ) : null}
                  {h.actionable ? <span className="high-actionable">请复核缺失内容</span> : null}
                </div>
                <p className="high-text">{h.text ?? ''}</p>
                {h.question ? (
                  <p className="high-q">
                    <span className="high-label">评委可能会问</span>
                    {h.question}
                  </p>
                ) : null}
                {h.why ? (
                  <p className="high-why">
                    <span className="high-label">为什么会崩</span>
                    {h.why}
                  </p>
                ) : null}
                {h.suggestion ? (
                  <p className="high-sug">
                    <span className="high-label">改材料怎么改</span>
                    {h.suggestion}
                  </p>
                ) : null}
                {h.quote && !h.actionable ? <p className="high-quote">「{h.quote}」</p> : null}
                {h.page !== null && h.page !== undefined ? (
                  <span className="high-where">
                    {h.section ? `${h.section} · ` : ''}P{h.page} · BLOCK {h.blockIdx}
                  </span>
                ) : h.blockIdx !== undefined && h.blockIdx >= 0 ? (
                  <span className="high-where">BLOCK {h.blockIdx}</span>
                ) : null}
              </article>
            ))}
          </section>
        ) : null}

        {/* ── 总建议 ── */}
        {data.advice ? (
          <section className="report-advice">
            <h2 className="report-col-title">下一步</h2>
            <p>{data.advice}</p>
          </section>
        ) : null}

        {/* ── 审议轨迹（明细）：谁问了什么、我怎么答的、给了几分 ── */}
        {ctx && ctx.trajectory.length > 0 ? (
          <section className="report-trajectory" aria-label="审议轨迹明细">
            <h2 className="report-col-title">
              审议轨迹
              <span className="report-polarity">{ctx.trajectory.length} 条</span>
            </h2>
            {ctx.trajectory.map((t) => (
              <article key={t.turnId} className="tr-item">
                <div className="tr-head">
                  <span className="tr-seq">{String(t.seq).padStart(2, '0')}</span>
                  <b className="tr-name">{t.personaName}</b>
                  {t.kind === 'followup' ? <span className="tr-kind">追问</span> : null}
                  {t.dimension ? <span className="tr-dim">{DIM_CN[t.dimension]}</span> : null}
                  {t.score !== null ? <span className="tr-score">{t.score}/5</span> : null}
                  {t.verifiedOk === 0 ? <span className="tr-unverified">出处未命中</span> : null}
                </div>
                <p className="tr-q">{t.question}</p>
                <p className="tr-a">
                  <span className="tr-label">你的回答</span>
                  {t.answer === null || t.answer === '' ? '（未作答）' : t.answer}
                </p>
              </article>
            ))}
          </section>
        ) : null}

        {/* ── 两条复练路径：报告的价值在"下一步"，不在"看完了" ── */}
        {ctx ? (
          <section className="report-actions" aria-label="复练">
            <h2 className="report-col-title">接着练</h2>
            <div className="actions-row">
              <button className="act-btn" type="button" onClick={startDrill} disabled={starting}>
                {starting ? '正在排席位…' : '再练一遍回答'}
                <span className="act-sub">同一份材料 · 只比临场表现</span>
              </button>
              <button
                className="act-btn is-ghost"
                type="button"
                onClick={() => router.push(`/upload?revise=${encodeURIComponent(ctx.sessionId)}`)}
              >
                改完材料再看一次
                <span className="act-sub">上传改后材料 · 比材料风险与质疑点增删</span>
              </button>
            </div>
            <p className="actions-ghost">
              REVISE = 比对材料风险　　DRILL = 比对临场表现
              <br />
              两条路各比各的：练回答不会让材料风险下降，改材料也不会提高你的临场分。
            </p>
            {startErr ? (
              <div className="err">
                <span className="code">E_START</span>
                {startErr}
              </div>
            ) : null}
          </section>
        ) : null}

        {/* MOCK 角标：回放数据必须当场说清楚，不能让演示数据被当成真实模型输出 */}
        {ctx?.mock ? (
          <p className="report-foot">
            MOCK 演示模式 · 报告评语来自固定回放，示例评分不评价你的实际回答。
          </p>
        ) : null}
        <nav className="report-foot-nav" aria-label="报告之后的去处">
          <Link href="/history">← 返回质询记录</Link>
          <Link href="/">回到首页</Link>
          <span>报告已保存，可以随时回来再看。</span>
        </nav>
      </main>
    </>
  );
}

/**
 * 二练对比块。
 *
 * 【为什么两类对比长得不一样，而不是一张"统一差值表"】
 * revise 比的是**材料**（风险降 = 好）；drill 比的是**你**（表现升 = 好）。
 * 合成一张表就要让读者自己记住"哪一列是完全反过来的"，读错的代价是把好转当成恶化。
 * 所以这里按 kind 分叉：revise 只出现风险行与质疑点增删；drill 只出现表现行。
 * **drill 永远不出现风险分差**（C17）——材料没换，那个差恒等于 0。
 */
function DeltaBlock({
  delta,
  prevId,
  reportId,
  initialReviews,
}: {
  delta: Delta;
  prevId: string | null;
  reportId: string;
  initialReviews: ReviewRow[];
}) {
  const isRevise = delta.kind === 'revise';
  const rows = isRevise ? delta.risk : delta.perf;
  const claims = delta.claims;

  // 【2026-12-13 W4】截断必须自证：数组被 slice(0,5) 截过，真实总数在 *Total 里。
  // 旧实现直接写 `claims.removed.length` → 说「改了 5 条」而真实是 7 条。
  // 少报不是少一行排版，是**陈述了错误的数字**，用户会拿它当验收凭据。
  // 旧报告没有这些字段 → 退回数组长度（读数不变，只是不自证）。
  const totalOf = {
    removed: claims?.removedTotal ?? claims?.removed.length ?? 0,
    added: claims?.addedTotal ?? claims?.added.length ?? 0,
    riskUp: claims?.riskUpTotal ?? claims?.riskUp.length ?? 0,
    riskDown: claims?.riskDownTotal ?? claims?.riskDown.length ?? 0,
  };
  const truncated = Boolean(
    claims &&
      (totalOf.removed > claims.removed.length ||
        totalOf.added > claims.added.length ||
        totalOf.riskUp > claims.riskUp.length ||
        totalOf.riskDown > claims.riskDown.length),
  );

  const nothing =
    !delta.caliberMismatch &&
    rows.length === 0 &&
    (!claims ||
      (totalOf.added === 0 &&
        totalOf.removed === 0 &&
        totalOf.riskUp === 0 &&
        totalOf.riskDown === 0 &&
        claims.absenceFilled === 0 &&
        claims.absenceIntroduced === 0));

  const showOverview = isRevise && !delta.caliberMismatch && delta.prevOverall !== undefined;

  // ── 人工复核的三态状态机（W4-C） ────────────────────────────────────────
  // 初始值取服务端给的 reviews（缺省 unreviewed）。
  // 为什么不做乐观更新：这是"结论"，写失败却先显示已解决，比慢一点更糟。
  const [reviews, setReviews] = useState<Record<string, ReviewVerdict>>(() => {
    const m: Record<string, ReviewVerdict> = {};
    for (const r of initialReviews) m[r.claimKey] = r.verdict;
    return m;
  });
  const [saving, setSaving] = useState<string | null>(null);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [saveErrFor, setSaveErrFor] = useState<string | null>(null);

  /** 与后端 claimKey() 同源：去空白与标点。两边必须一致，否则复核结论会对不上条目。 */
  const reviewKeyOf = (text: string) => text.replace(/[\s\p{P}\p{S}]/gu, '');
  const reviewOf = (key: string): ReviewVerdict => reviews[key] ?? 'unreviewed';
  const [pendingOnly, setPendingOnly] = useState(false);
  const [reviewPage, setReviewPage] = useState(0);
  const reviewItems = (claims?.removed ?? []).map(c => ({ ...c, key: reviewKeyOf(c.text) }));
  const keys = new Set(reviewItems.map(c => c.key).filter(Boolean));
  const pending = [...keys].filter(k => reviewOf(k) === 'unreviewed').length;
  const filtered = pendingOnly ? reviewItems.filter(c => c.key && reviewOf(c.key) === 'unreviewed') : reviewItems;
  const pageSize = 5;
  const pageCount = Math.ceil(filtered.length / pageSize);
  const page = Math.max(0, Math.min(reviewPage, pageCount - 1));
  const first = page * pageSize;

  const setReview = useCallback(
    async (claimKey: string, verdict: ReviewVerdict) => {
      if (!reportId) return;
      setSaving(claimKey);
      setSaveErr(null);
      setSaveErrFor(null);
      try {
        const res = await fetch(`/api/reports/${reportId}/reviews`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ claimKey, verdict }),
        });
        const j = (await res.json()) as { ok?: boolean; message?: string; review?: { verdict?: ReviewVerdict } };
        if (!res.ok || j.ok === false) throw new Error(j.message ?? `保存失败（${res.status}）`);
        // 以服务端回传的值为准，不拿本地猜测覆盖
        const saved = j.review?.verdict ?? verdict;
        setReviews((prev) => ({ ...prev, [claimKey]: saved }));
      } catch (e) {
        setSaveErr((e as Error).message);
        setSaveErrFor(claimKey);
      } finally {
        setSaving(null);
      }
    },
    [reportId],
  );

  return (
    // id="delta" 让这个块可以被直接引用（探针与"四要素同屏"验收都指向它）；
    // scroll-margin-top 是给顶部 54px 常驻横条留的位置，否则滚动过来标题会被遮住。
    <section className="delta" id="delta" aria-label="二练对比">
      <h2 className="report-col-title">
        {isRevise ? '材料风险分差' : '临场表现分差'}
        <span className="report-polarity">
          {isRevise ? '负值表示风险分下降，改稿效果需核对原文' : '正值 = 表现提升'}
          {prevId ? ` · 对比上一场 ${prevId.slice(0, 8)}…` : ''}
        </span>
      </h2>

      {/*
        【跨口径保护】上一场报告产生于 v1 计分口径（未核验 quote 按 0.5 计过），
        本场是 v2a。此时的差值不是"材料变好了"，是"换了一把尺子"——
        同一句话在两个口径下会算出不同的分。宁可如实说不能比，也不能给一个假分差。
      */}
      {delta.caliberMismatch ? (
        <p className="delta-caliber">
          两份报告采用不同的引文或缺失范围计分规则。
          两场的风险分不是用同一把尺子量出来的，因此这里不给分差——这是口径变更，不是材料改善。
          下方"质疑点增删"仍然可比，因为它按文本对齐、与计分口径无关。
        </p>
      ) : null}

      {/*
        【四要素的 ①②：改前 / 改后总览】
        数字由后端 deltaFor 用 overallOfCells 一次算好落库，**页面不重算**。
        理由：ctx.overallRisk 是"从落库格子推导"，若这里再算一遍就有了两套口径——
        一处改了权重，同屏两个数字当场互相矛盾。
      */}
      {showOverview ? (
        <div className="delta-overview">
          <span className="do-label">全部材料风险</span>
          <span className="do-from">{delta.prevOverall ?? '—'}</span>
          <span className="do-arrow">→</span>
          <span className="do-to">{delta.nowOverall ?? '—'}</span>
          {typeof delta.prevOverall === 'number' && typeof delta.nowOverall === 'number' ? (
            <span className={`do-val ${delta.nowOverall < delta.prevOverall ? 'is-good' : delta.nowOverall > delta.prevOverall ? 'is-bad' : ''}`}>
              {delta.nowOverall - delta.prevOverall > 0 ? '+' : ''}
              {delta.nowOverall - delta.prevOverall}
            </span>
          ) : null}
        </div>
      ) : null}

      {/*
        【四要素的 ③：可比性说明】
        两个数都要给：comparable = 两侧都有有效分数的维度数，changed = 其中真的变了的。
        只给 changed 会把"分数没变"误说成"不可比"——那是两种完全不同的结论。
      */}
      {isRevise && !delta.caliberMismatch && typeof delta.comparable === 'number' ? (
        <p className="delta-comparable">
          两侧都有有效分数的维度 <b>{delta.comparable}</b>/4，其中 <b>{delta.changed ?? rows.length}</b> 个发生变化
          {typeof delta.comparable === 'number' && (delta.changed ?? rows.length) < delta.comparable
            ? `（其余 ${delta.comparable - (delta.changed ?? rows.length)} 个分数没变，不是不可比）`
            : ''}
        </p>
      ) : null}

      {nothing ? (
        <p className="delta-empty">
          与上一场没有可比项：两场覆盖的维度不相交，或各项分数没有变化。
          这不是"没有改善"，而是"这一次没法比"。
        </p>
      ) : null}

      {rows.length > 0 ? (
        <div className="delta-rows">
          {rows.map((r) => {
            const diff = r.now - r.prev;
            // revise：风险下降是好事（绿）；drill：表现上升是好事（绿）
            const good = isRevise ? diff < 0 : diff > 0;
            return (
              <div className="delta-row" key={`${delta.kind}-${r.dimension}`}>
                <span className="delta-dim">{DIM_CN[r.dimension]}</span>
                <span className="delta-from">{r.prev}</span>
                <span className="delta-arrow">→</span>
                <span className="delta-to">{r.now}</span>
                <span className={`delta-val ${good ? 'is-good' : 'is-bad'}`}>
                  {diff > 0 ? '+' : ''}
                  {diff}
                </span>
              </div>
            );
          })}
        </div>
      ) : null}

      {/*
        【四要素的 ④：质疑点增删】
        计数一律走 *Total（真实总数），列表只显示前 5 条时显式写「只列前 N 条」。
      */}
      {isRevise && claims ? (
        <div className="claim-diff">
          <p className="cd-sum">
            质疑点 <b>{claims.prevTotal}</b> → <b>{claims.nowTotal}</b> 条 · 两场都还在 {claims.kept} 条
            {claims.absenceFilled > 0 ? ` · 本条由缺失类变为可引原文 ${claims.absenceFilled} 条` : ''}
            {claims.absenceIntroduced > 0 ? ` · 反而引不出原文 ${claims.absenceIntroduced} 条` : ''}
          </p>
          {truncated ? (
            <p className="cd-trunc">
              部分分组只保留了前几条明细，标题显示该组总数。
            </p>
          ) : null}
          {totalOf.removed > 0 ? (
            <div className="cd-group">
              {/*
                【文案铁律】不能写"改掉了"。
                这组条目是"上一场有、这一场没再检出"，而"没再检出"至少有三种原因：
                真的改了、模型这次没抽到、以及原句措辞变了导致文本对齐失败。
                写成"改掉了"是把系统的一次检测结果冒充成用户的一次改动——
                这比算错分更难解释，因为用户会拿它当验收凭据。
              */}
              <span className="cd-label is-good">
                本次未再检出 {totalOf.removed} 条
                {totalOf.removed > claims.removed.length ? `（旧报告只保存了前 ${claims.removed.length} 条）` : ''}
              </span>
              {reviewItems.length > 1 && (
                <div className="review-tools">
                  <span role="status">已复核 {keys.size - pending} / {keys.size} 项</span>
                  <button type="button" className={'rv-btn' + (pendingOnly ? ' is-on' : '')}
                    aria-pressed={pendingOnly} disabled={saving !== null}
                    onClick={() => { setPendingOnly(!pendingOnly); setReviewPage(0); }}>
                    只看未复核（{pending}）
                  </button>
                  {pageCount > 1 && (
                    <nav aria-label="复核列表翻页">
                      <button type="button" className="rv-btn" disabled={!page || saving !== null}
                        onClick={() => setReviewPage(page - 1)}>上一页</button>
                      <span aria-live="polite">{page + 1} / {pageCount}</span>
                      <button type="button" className="rv-btn" disabled={page + 1 >= pageCount || saving !== null}
                        onClick={() => setReviewPage(page + 1)}>下一页</button>
                    </nav>
                  )}
                </div>
              )}
              {keys.size < reviewItems.length && <p className="cd-trunc">相同问题共用复核结论。没有有效文字的条目不计入进度。</p>}
              {pendingOnly && !pending && <p role="status">已完成全部可复核项。关闭筛选可查看或修改结论。</p>}
              <ul>
                {filtered.slice(first, first + pageSize).map((c, i) => {
                  // 【每条都要有人工判定】系统只能说"这一轮没再抽到这条"，
                  // 说"已解决"必须有人的判断 —— 所以默认值是「未复核」，不是「已解决」。
                  const key = c.key;
                  const cur = reviewOf(key);
                  return (
                    <li key={`rm-${first + i}-${key}`}>
                      <span className="cd-dim">{DIM_CN[c.dimension as Dim] ?? c.dimension}</span>
                      {c.text}
                      <span className="cd-review" role="group" aria-label="人工复核结论">
                        {REVIEW_ORDER.map((v) => (
                          <button
                            key={v}
                            type="button"
                            className={`rv-btn${cur === v ? ' is-on' : ''}${v === 'unreviewed' ? ' is-default' : ''}`}
                            aria-pressed={cur === v}
                            disabled={!key || saving !== null}
                            onClick={() => void setReview(key, v)}
                          >
                            {REVIEW_LABEL[v]}
                          </button>
                        ))}
                        {saving === key ? <span className="rv-hint">保存中…</span> : null}
                        {saveErr && saveErrFor === key ? <span className="rv-err">{saveErr}</span> : null}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
          {totalOf.added > 0 ? (
            <div className="cd-group">
              <span className="cd-label is-bad">
                新出现 {totalOf.added} 条
                {totalOf.added > claims.added.length ? `（只列前 ${claims.added.length} 条）` : ''}
              </span>
              <ul>
                {claims.added.map((c, i) => (
                  <li key={`ad-${i}`}>
                    <span className="cd-dim">{DIM_CN[c.dimension as Dim] ?? c.dimension}</span>
                    {c.text}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {totalOf.riskDown > 0 ? (
            <div className="cd-group">
              <span className="cd-label is-good">
                风险下调 {totalOf.riskDown} 条
                {totalOf.riskDown > claims.riskDown.length ? `（只列前 ${claims.riskDown.length} 条）` : ''}
              </span>
              <ul>
                {claims.riskDown.map((c, i) => (
                  <li key={`dn-${i}`}>
                    <span className="cd-risk">
                      {c.prevRisk} → {c.nowRisk}
                    </span>
                    {c.text}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {totalOf.riskUp > 0 ? (
            <div className="cd-group">
              <span className="cd-label is-bad">
                风险上调 {totalOf.riskUp} 条
                {totalOf.riskUp > claims.riskUp.length ? `（只列前 ${claims.riskUp.length} 条）` : ''}
              </span>
              <ul>
                {claims.riskUp.map((c, i) => (
                  <li key={`up-${i}`}>
                    <span className="cd-risk">
                      {c.prevRisk} → {c.nowRisk}
                    </span>
                    {c.text}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}

      {!isRevise ? (
        // drill 必须自证"我没有风险分差"，否则读者会以为漏了一块
        <p className="delta-note">
          这一场材料一个字没改，所以风险分不会变——drill 只比你的临场表现。
          想让材料风险下降，请走「改完材料再看一次」。
        </p>
      ) : null}
    </section>
  );
}

const DIMS: Dim[] = ['logic', 'evidence', 'depth', 'expression'];

const DIM_CN: Record<Dim, string> = {
  logic: '逻辑链',
  evidence: '证据',
  depth: '技术深度',
  expression: '表达',
};

/** 风险等级 → CSS 类（只编码数据，不当装饰） */
function riskLevelCss(score: number): string {
  if (score >= 70) return ' is-high';
  if (score >= 40) return ' is-mid';
  return ' is-low';
}

// ─────────────────────────────────────────────────────────────────────────────
// S3 · 优先复核卡的选条口径
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 优先复核的选条依据（与 `lib/report.ts` 的同名类型保持一致）。
 *
 * 【为什么页面里要再写一份纯函数，而不是直接 import lib/report.ts】
 * 页面是 client component，`lib/report.ts` 里有 `import type { Block }` 与
 * 报告聚合的整套依赖；把它拉进客户端 bundle 不划算，也没必要。
 * 但**口径必须与服务端一致**——服务端那份有单测钉着（tests/report.test.ts T1–T6），
 * 这里只做同一套排序的等价实现，两边任一改动都要同步。
 */
type PriorityBasis = 'verified' | 'pending' | 'none';

function pickPriorityReview<H extends { claimId: string; risk: number; verified?: 0 | 1 | null; suggestion?: string }>(
  high: H[],
): { pick: H | null; basis: PriorityBasis; verifiedScored: number; pending: number; alternates: H[] } {
  const verified = high.filter((h) => h.verified === 1);
  const pending = high.length - verified.length;
  const byId = (a: H, b: H) => (a.claimId < b.claimId ? -1 : a.claimId > b.claimId ? 1 : 0);

  if (verified.length > 0) {
    const ordered = [...verified].sort((a, b) => {
      if (b.risk !== a.risk) return b.risk - a.risk;
      const aHas = (a.suggestion ?? '').trim().length > 0 ? 1 : 0;
      const bHas = (b.suggestion ?? '').trim().length > 0 ? 1 : 0;
      if (bHas !== aHas) return bHas - aHas;
      return byId(a, b);
    });
    // 上界 2：首屏高度预算。再多会把摘要块撑出一屏。
    return { pick: ordered[0] ?? null, basis: 'verified', verifiedScored: verified.length, pending, alternates: ordered.slice(1, 3) };
  }

  if (high.length > 0) {
    const ordered = [...high].sort((a, b) => (b.risk !== a.risk ? b.risk - a.risk : byId(a, b)));
    return { pick: ordered[0] ?? null, basis: 'pending', verifiedScored: 0, pending, alternates: [] };
  }

  return { pick: null, basis: 'none', verifiedScored: 0, pending: 0, alternates: [] };
}

/**
 * 优先复核卡（S3-5）。
 *
 * 【为什么要有这一张卡】首屏两条 `<li>` 只说了"最危险的两条是什么"，
 * 没回答"我现在该干嘛"。这张卡补的是**行动**：为何值得核查 + 下一步 + 去看原文。
 *
 * 【三条硬约束】
 * 1. **不复述 `text`**：上面两条 li 已经念过一遍，重复只是把首屏撑高；
 * 2. **状态必须显式**：待核验的条目要说「待核验 · 不计分」，不能让它看起来像已证实；
 * 3. `why`/`suggestion` 为空时（报告模型降级）显示固定文案，**不许留白也不许编**。
 */
function PriorityReviewCard({
  high,
  docId,
  onOpen,
}: {
  high: HighRisk[];
  docId: string | null;
  onOpen: (l: Locator) => void;
}) {
  // alternates 此处不用：卡片只留一行"另有 N 条"的计数，不逐条列出（首屏高度预算）
  const { pick, basis, verifiedScored, pending } = pickPriorityReview(high);

  if (basis === 'none' || !pick) {
    // C8：空态也要有话说，不能让这块凭空消失
    return (
      <section className="glance-priority" aria-label="优先复核">
        <div className="gp-head">
          <b className="gp-title">优先复核</b>
        </div>
        <p className="gp-empty">本场没有可复核的高风险条目。</p>
      </section>
    );
  }

  const isAbsence = pick.locatorKind === 'absence';
  const isPending = basis === 'pending';
  const hasWhy = Boolean((pick.why ?? '').trim());
  const hasNext = Boolean((pick.suggestion ?? '').trim());
  const fallback = '本条没有模型建议（报告模型降级时）· 可直接查看原文';

  return (
    <section className="glance-priority" aria-label="优先复核">
      <div className="gp-head">
        <b className="gp-title">优先复核</b>
        <span className="gp-dim">{DIM_CN[pick.dimension as Dim] ?? pick.dimension}</span>
        <span className="gp-risk">风险 {pick.risk}/5</span>
        {/*
          状态徽：三种情况分开写。
          · 已核验 → 「✓ 逐字命中」，与左栏 locator 按钮同一套话术
          · 待核验 → 「待核验 · 不计分」，并说明它没进风险分分母（W1 口径）
          · 字段缺失（旧报告）→ 「校验状态未知」，不许猜成已核验
        */}
        {pick.verified === 1 ? (
          <span className="gp-state is-ok">✓ 逐字命中</span>
        ) : pick.verified === 0 ? (
          <span className="gp-state is-pending">待核验 · 不计分</span>
        ) : pick.verified === null ? (
          <span className="gp-state is-pending">{pick.scopeValid === false ? '范围待核验 · 不计分' : pick.scopeValid ? '范围已核验 · 内容待复核' : '缺失类 · 请核对范围'}</span>
        ) : (
          <span className="gp-state">校验状态未知</span>
        )}
      </div>

      {/*
        pending 态不许写「最该先改」：那条引文没通过机检，
        风险分可能来自模型看错了原文。正确的动作是"先核实这条是否成立"。
      */}
      <p className="gp-lead">
        {isPending
          ? isAbsence
            ? '先核实这条是否成立。请核对检索范围，再确认材料是否缺少相关说明。'
            : '先核实这条是否成立。请回到原文核对引文。'
          : '这一条已通过逐字机检，是当前最值得先处理的高风险点。'}
      </p>

      {hasWhy ? <p className="gp-why">{pick.why}</p> : <p className="gp-why is-fallback">{fallback}</p>}
      {hasNext ? <p className="gp-next">{pick.suggestion}</p> : null}

      <div className="gp-actions">
        {/* 卡内按钮走同页面板（快路径）：先看一眼再决定要不要去原文页 */}
        {isAbsence ? (
          <span className="gp-absence">
            检索范围：{pick.scope ?? pick.section ?? '未标注'}
          </span>
        ) : (
          <button
            type="button"
            className="gp-open"
            onClick={() =>
              onOpen({
                blockIdx: pick.blockIdx ?? -1,
                page: pick.page ?? null,
                section: pick.section ?? null,
                quote: pick.quote ?? '',
                kind: 'quote',
                verified: pick.verified ?? null,
              })
            }
          >
            查看原文 →
          </button>
        )}
        {/* 权威路径是深链：跨页、可复制、能看上下文 */}
        {docId ? (
          <a
            className="gp-link"
            href={`/doc/${docId}?dim=${pick.dimension}&claim=${pick.claimId}#claim-${pick.claimId}`}
          >
            {isAbsence ? '看缺在哪' : '在原文页中定位'}
          </a>
        ) : null}
        {verifiedScored > 1 ? (
          <span className="gp-alt">另有 {verifiedScored - 1} 条已核验高危</span>
        ) : null}
        {pending > 0 && !isPending ? (
          <span className="gp-alt">· 另有 {pending} 条可人工复核</span>
        ) : null}
      </div>
    </section>
  );
}

/** 判分 5 档 → 轨迹圆点颜色（低分是危险的，用朱红；高分用竹青） */
function scoreDotCss(score: number): string {
  if (score >= 4) return 'is-good';
  if (score >= 3) return 'is-mid';
  return 'is-bad';
}

/**
 * 判分 5 档 → 0–100 百分比（散点横轴用）。
 *
 * 与 lib/prompts/evaluate.v1.ts 的 scoreToPercent 同口径——
 * 这里必须自己算一份，因为页面是 client 组件，不能 import 服务端的 prompt 模块。
 * 两处都是同一行公式（钳位后 ×20），改动时都要改。
 */
function scorePercent(score: number): number {
  const clamped = Math.max(0, Math.min(5, score));
  return Math.round(clamped * 20);
}

/** ISO 时间 → 本地「MM-DD HH:mm」（报告的落款时间） */
function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
