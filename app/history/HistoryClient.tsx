'use client';

// app/history/HistoryClient.tsx —— 质询记录页（只读回访）
//
// 【用户场景】上次预演的报告、进行到一半的会话，关掉页面后应该还能找回来。
// 这里只展示本地已保存的事实：材料名、模式、状态、已落库总分、改稿风险变化、人工复核进度。
// 不重新调用模型，不重新抽 claims，不改写任何报告。
//
// 【信息层级】一条记录先回答「哪份材料、哪类场次、结束没有」，
// 再给正向/反向分数（材料风险越高越危险 / 临场表现越高越好），
// 最后给一个明确主动作（看报告/继续作答）。drill 不出现风险分差。

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { HISTORY_MODE_LABEL, type HistoryItem } from '@/lib/history';
import './history.css';

type LoadStatus = 'loading' | 'ready' | 'error';

type HistoryResponse = { ok?: boolean; items?: HistoryItem[]; error?: string };

function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return '时间未知';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function signed(n: number): string {
  if (n === 0) return '0（持平）';
  return n > 0 ? `+${n}` : `−${Math.abs(n)}`;
}

function statusOf(it: HistoryItem): string {
  if (it.reportId) return '已出报告';
  if (it.state === 'REPORTED') return '报告记录缺失';
  if (it.state === 'ENDED') return '已结束，待出报告';
  return '进行中';
}

export default function HistoryPage() {
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [items, setItems] = useState<HistoryItem[]>([]);

  const load = useCallback(async () => {
    setStatus('loading');
    try {
      const res = await fetch('/api/history', { cache: 'no-store' });
      const data = (await res.json().catch(() => null)) as HistoryResponse | null;
      if (!res.ok || !data?.ok || !Array.isArray(data.items)) {
        throw new Error('E_HISTORY_LOAD');
      }
      setItems(data.items);
      setStatus('ready');
    } catch {
      setStatus('error');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const reported = items.filter((it) => !!it.reportId).length;
  const ongoing = items.filter((it) => !it.reportId && it.state !== 'REPORTED').length;

  return (
    <>
      <div className="history-ribbon">
        <b>预演</b>
        <span>质询记录 · 最近 50 场预演</span>
      </div>

      <main className="history-shell">
        <header className="history-head">
          <div>
            <div className="history-badge">REVIEW LOG · 本机记录</div>
            <h1 className="history-title">质询记录</h1>
          </div>
          <nav className="history-nav" aria-label="质询记录导航">
            <Link className="history-btn" href="/upload">开始新预演</Link>
            <Link className="history-btn is-ghost" href="/">返回首页</Link>
          </nav>
        </header>

        <p className="history-lede">
          这里最多显示本机最近 50 场预演。报告保留生成时的结果，人工复核与后续练习另存。
          关掉页面后，可以从这里回到报告，或继续没答完的那一场。
        </p>

        {status === 'ready' && items.length > 0 ? (
          <div className="history-summary" aria-label="记录统计">
            <span>共 <b>{items.length}</b> 场</span>
            <span>已出报告 <b>{reported}</b> 场</span>
            <span>可继续 <b>{ongoing}</b> 场</span>
            <span className="history-summary-note">最新在前 · 最多显示 50 场</span>
          </div>
        ) : null}

        {status === 'loading' ? (
          <section className="history-state" aria-live="polite" aria-busy="true">
            <div className="history-state-kicker">LOADING · 正在翻记录</div>
            <div className="history-skeleton" aria-hidden="true" />
            <div className="history-skeleton is-short" aria-hidden="true" />
            <p>正在读取本机保存的质询记录…</p>
          </section>
        ) : null}

        {status === 'error' ? (
          <section className="history-state is-error" role="alert">
            <div className="history-state-kicker">E_HISTORY_LOAD</div>
            <h2>暂时读不到质询记录</h2>
            <p>本地服务可能正在启动，或这次请求没有返回。已有记录不会因此丢失，请稍后重试。</p>
            <button type="button" className="history-btn" onClick={() => void load()}>
              重新读取
            </button>
          </section>
        ) : null}

        {status === 'ready' && items.length === 0 ? (
          <section className="history-state is-empty">
            <div className="history-state-kicker">NO RECORDS YET · 还没有记录</div>
            <h2>第一场预演，会从这里开始留痕</h2>
            <p>
              上传一份论文、项目文档或简历，经历三位评委的质询并拿到报告。
              做完之后，报告、改稿重审与练习入口都会出现在这里。
            </p>
            <div className="history-empty-actions">
              <Link className="history-btn" href="/upload">开始第一场预演 →</Link>
              <Link className="history-btn is-ghost" href="/">返回首页</Link>
            </div>
          </section>
        ) : null}

        {status === 'ready' && items.length > 0 ? (
          <ul className="history-list" aria-label="质询记录列表">
            {items.map((it, index) => {
              const ready = !!it.reportId;
              const modeLabel = HISTORY_MODE_LABEL[it.mode];
              const primaryHref = ready
                ? `/report/${encodeURIComponent(it.id)}`
                : it.state === 'REPORTED'
                  ? null
                  : `/session/${encodeURIComponent(it.id)}`;
              const primaryLabel = ready
                ? '查看报告 →'
                : it.state === 'ENDED'
                  ? '继续处理 →'
                  : '继续这场质询 →';
              const showRisk = ready && it.mode !== 'drill';
              const showPerf = ready;
              const d = it.delta;
              const hasReview = !!d && d.kind === 'revise' && d.removedTotal > 0;
              const hasRiskDelta = !!d && d.kind === 'revise' && d.riskChange !== null;
              return (
                <li key={it.id}>
                  <article className={`history-card is-${it.mode}`} aria-labelledby={`history-doc-${index}`}>
                    <div className="history-main">
                      <div className="history-topline">
                        <span className={`history-mode is-${it.mode}`}>{modeLabel}</span>
                        <span className={`history-status ${ready ? 'is-ready' : 'is-open'}`}>{statusOf(it)}</span>
                        <span className="history-no">#{String(index + 1).padStart(2, '0')}</span>
                        <time className="history-time" dateTime={it.startedAt}>{fmtTime(it.startedAt)}</time>
                      </div>

                      <h2 className="history-doc" id={`history-doc-${index}`}>{it.docName}</h2>

                      {ready ? (
                        <div className="history-facts">
                          {showRisk ? (
                            <div className="history-fact is-risk">
                              <span className="history-fact-label">材料风险</span>
                              <b>{it.risk === null ? '—' : it.risk}</b>
                              <small>越高越危险</small>
                            </div>
                          ) : null}
                          {showPerf ? (
                            <div className="history-fact is-perf">
                              <span className="history-fact-label">临场表现</span>
                              <b>{it.performance === null ? '—' : it.performance}</b>
                              <small>越高越好</small>
                            </div>
                          ) : null}
                          {it.mode === 'drill' ? (
                            <div className="history-fact-note">同材料练习 · 只比临场表现，不比较材料风险</div>
                          ) : null}
                        </div>
                      ) : (
                        <p className="history-unfinished">还没有最终报告。原始回答与进度都已保存，可以回去接着答。</p>
                      )}

                      {hasRiskDelta && d ? (
                        <div className="history-delta">
                          <span className="history-delta-label">改稿风险</span>
                          <span className="history-delta-track">
                            {d.prevRisk === null ? '—' : d.prevRisk}
                            <span aria-hidden="true"> → </span>
                            {d.nowRisk === null ? '—' : d.nowRisk}
                          </span>
                          <span className="history-delta-chip">{signed(d.riskChange as number)}</span>
                          <small>负值表示材料风险下降；是否真的改好，仍要对照原文</small>
                        </div>
                      ) : null}

                      {hasReview && d ? (
                        <div className="history-review">
                          <span>人工复核</span>
                          {(d.reviewable ?? 0) > 0 ? <b>{d.reviewed} / {d.reviewable}</b> : <b>无可复核项</b>}
                          <small>本次未再检出 {d.removedTotal} 条，报告中可复核 {d.reviewable ?? 0} 项</small>
                        </div>
                      ) : null}
                    </div>

                    <div className="history-actions">
                      {primaryHref ? (
                        <Link className="history-primary" href={primaryHref}>{primaryLabel}</Link>
                      ) : (
                        <span className="history-missing">报告记录缺失</span>
                      )}
                      {it.docId ? (
                        <Link className="history-secondary" href={`/doc/${encodeURIComponent(it.docId)}`}>
                          查看材料原文
                        </Link>
                      ) : null}
                    </div>
                  </article>
                </li>
              );
            })}
          </ul>
        ) : null}

        <footer className="history-foot">
          <span>预演 · REHEARSAL · 质询记录</span>
          <span>记录只保存在本机 SQLite，不上传云端。</span>
        </footer>
      </main>
    </>
  );
}
