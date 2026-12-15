'use client';

// app/upload/page.tsx —— 上传页（方向 E：暖纸 · 朱批）
//
// 这个页面的职责就是一件事：把「这个文件到底被解析成了什么」说清楚。
// 所以它必须同时显示：已解析 N 页 / M 块、mode（paged 还是 flow）、
// density（是不是薄材料），以及前 3 块原文预览——让用户一眼看出「解析没坏」。
//
// 不做的：样式美化之外的功能、质疑点抽取、LLM 调用。

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import './upload.css';

type PreviewBlock = {
  idx: number;
  page: number | null;
  section: string | null;
  text: string;
};

type DocResult = {
  docId: string;
  name: string;
  pages: number | null;
  chars: number;
  mode: 'paged' | 'flow';
  density: 'thin' | 'normal' | 'heavy';
  blocks: number;
  preview: PreviewBlock[];
};

type DocRow = {
  id: string;
  name: string;
  pages: number | null;
  chars: number;
  mode: string;
  density: string;
  created_at: string;
};

type Fail = { code: string; message: string };

/** 演示模式下的内置样例（由 /api/demo 提供） */
type DemoDoc = {
  docId: string;
  name: string;
  pages: number | null;
  chars: number;
  mode: string;
  density: string;
  claims: number;
  slot: 0 | 1;
  label: string;
  hint: string;
};

/** /api/demo 的 samples 清单项：在场的有 docId，不在场的只有 missing 标记 */
type DemoSampleEntry = {
  slot: 0 | 1;
  label: string;
  hint: string;
  file?: string;
  missing?: boolean;
  docId?: string;
  name?: string;
  pages?: number | null;
  chars?: number;
  claims?: number;
};

const MODE_LABEL: Record<string, string> = {
  paged: 'PAGED · 有物理页',
  flow: 'FLOW · 无物理页',
};

const DENSITY_LABEL: Record<string, string> = {
  thin: 'THIN · 材料偏薄，将走通用质询',
  normal: 'NORMAL',
  heavy: 'HEAVY · 材料很厚',
};

export default function UploadPage() {
  const [hot, setHot] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pct, setPct] = useState(0);
  const [doc, setDoc] = useState<DocResult | null>(null);
  const [fail, setFail] = useState<Fail | null>(null);
  const [docs, setDocs] = useState<DocRow[]>([]);
  /**
   * 演示模式标记。
   *
   * 【为什么不直接读环境变量】这是 client component，读不到服务端的 MOCK_LLM。
   * 由 `/api/health` 带出来（服务端知道真相），前端只是照着置灰。
   * 注意：**前端置灰只是提示，真正的拦截在服务端**（见 lib/demo.ts 的注释）——
   * 绕过前端有无数种办法，只有服务端拒绝才算拦住。
   */
  const [mockMode, setMockMode] = useState(false);
  /** 演示模式下可用的内置样例（读不到时为 null，界面给出可读原因） */
  const [demoDoc, setDemoDoc] = useState<DemoDoc | null>(null);
  const [demoErr, setDemoErr] = useState<string | null>(null);
  /** 演示模式的两份样例清单（原版 / 改后），缺失的那份标灰但不消失 */
  const [demoSamples, setDemoSamples] = useState<DemoSampleEntry[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  /**
   * 复练「revise」的上一场会话 id（从报告页的「改完材料再看一次」带过来）。
   *
   * 【为什么要一路透传到 doc 页】revise 的语义是"同一份作品的新版本重新送审"，
   * 少了这个 id，重审就变成一场孤立的普通评审 —— 报告里不会有风险分差，
   * 用户也就看不到"改材料到底把风险降低了多少"，而这恰恰是 revise 唯一的说服力。
   */
  const [reviseFrom, setReviseFrom] = useState<string | null>(null);
  const docUrl = (docId: string) =>
    `/doc/${docId}${reviseFrom ? `?revise=${encodeURIComponent(reviseFrom)}` : ''}`;

  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get('revise');
    if (v) setReviseFrom(v);
  }, []);

  const loadList = useCallback(async () => {
    try {
      const r = await fetch('/api/docs', { cache: 'no-store' });
      const j = await r.json();
      if (j.ok) setDocs(j.docs ?? []);
    } catch {
      /* 列表拉不到不影响上传主流程 */
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  // 读一次演示模式标记（health 里带 mock 字段）
  useEffect(() => {
    let alive = true;
    fetch('/api/health', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j: { ok?: boolean; mock?: boolean }) => {
        if (alive && j.ok) setMockMode(Boolean(j.mock));
      })
      .catch(() => {
        /* 读不到就按真实模式展示：宁可多给一个入口，也不要在真实模式下把上传锁死 */
      });
    return () => {
      alive = false;
    };
  }, []);

  // 演示模式下取内置样例（给"一键进入"用）
  useEffect(() => {
    if (!mockMode) return;
    let alive = true;
    fetch('/api/demo', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j: { ok?: boolean; message?: string; samples?: DemoSampleEntry[] } & Partial<DemoDoc>) => {
        if (!alive) return;
        // 清单先落地：即使当前槽位取不到，也要让用户看见"原版 / 改后"两条分别是什么状态
        if (Array.isArray(j.samples)) setDemoSamples(j.samples);
        if (j.ok) setDemoDoc(j as DemoDoc);
        else setDemoErr(j.message ?? '演示库中还没有可用的内置样例。');
      })
      .catch(() => {
        if (alive) setDemoErr('读不到演示样例，请确认服务已启动。');
      });
    return () => {
      alive = false;
    };
  }, [mockMode]);

  const upload = useCallback(
    async (file: File) => {
      setBusy(true);
      setFail(null);
      setDoc(null);
      setPct(0);

      // 进度条走 XHR，因为 fetch 拿不到上传进度
      const body = new FormData();
      body.append('file', file);

      const xhr = new XMLHttpRequest();
      const done = new Promise<{ ok: boolean; data: unknown }>((resolve) => {
        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable) setPct(Math.round((e.loaded / e.total) * 100));
        };
        xhr.onload = () => {
          try {
            const j = JSON.parse(xhr.responseText);
            resolve({ ok: xhr.status >= 200 && xhr.status < 300, data: j });
          } catch {
            resolve({ ok: false, data: { message: '服务端返回了无法解析的响应。' } });
          }
        };
        xhr.onerror = () => resolve({ ok: false, data: { message: '网络中断，上传失败。' } });
      });

      xhr.open('POST', reviseFrom ? '/api/docs?revise=' + encodeURIComponent(reviseFrom) : '/api/docs');
      xhr.send(body);

      const res = await done;
      setBusy(false);

      if (!res.ok) {
        const d = res.data as Partial<Fail>;
        setFail({ code: d.code ?? 'E_UNKNOWN', message: d.message ?? '上传失败。' });
        return;
      }

      const j = res.data as { ok: boolean } & DocResult;
      setPct(100);
      setDoc(j);
      void loadList();
    },
    [loadList, reviseFrom],
  );

  const onPick = useCallback(
    (files: FileList | null) => {
      const f = files?.[0];
      if (f) void upload(f);
    },
    [upload],
  );

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setHot(false);
      if (busy) return;
      onPick(e.dataTransfer?.files ?? null);
    },
    [busy, onPick],
  );

  return (
    <>
      <div className="ribbon">
        <b>预演 · 质询台</b>
        <span>UPLOAD · 材料接入</span>
        <Link className="ribbon-link" href="/history" style={{ marginLeft: 'auto' }}>
          质询记录 →
        </Link>
      </div>

      <main className="shell">
        <div className="hero-badge">STAGE 01 · 材料接入</div>
        <h1 className="wordmark">预演</h1>
        <p className="lede">
          先把你准备好的材料交给质询台。系统会逐页取文本、切成可溯源的文本块——
          后面三位评委说的每一句质疑，都要能点回这里的某一块原文。
        </p>

        {/* 改后重审：明确告诉用户"这次上传会被当成上一场那份材料的新版本" */}
        {reviseFrom ? (
          <div className="err" style={{ borderLeftColor: 'var(--dim-depth)', background: 'var(--paper-2)' }}>
            <span className="code" style={{ color: 'var(--dim-depth)' }}>改后重审</span>
            你正在为上一场（{reviseFrom.slice(0, 8)}…）提交<b>改后的材料</b>。
            在下一页选择「用改后材料重审」，对照两次质疑点的变化，再核实原文是否解决了问题。
          </div>
        ) : null}

        <div className="frame">
          {/*
            演示模式的样例说明（§3.9 前提①）
            —— 零 Key 下只接受内置样例，这里负责讲清"白名单是哪两份、各自做什么用"。
            真正的拦截在服务端（POST /api/docs 用内容指纹判定 checkDemoOnly），
            前端只负责不误导。

            【2026-12-13 W4：从"禁用"改成"白名单"】
            旧版本把 file input 整体 disabled，代价是**改后样例没有入口**，
            用户只能靠 URL 直达 —— 既不诚实也不好演示。
            D2 的语义本来就是"白名单"而不是"禁用"：接受但会校验，
            选到别的文件由服务端返回 E_MOCK_NOT_DEMO 并在 fail 区展示。
          */}
          {mockMode && (
            <div className="mock-block" role="note">
              <p className="mb-hd">
                演示模式只支持两份内置样例
                <span className="mb-how-inline">
                  要看自己的材料：切到顶部「真实 · 实时模型」，或把 <code>MOCK_LLM</code> 设为 <code>0</code> 后重启
                </span>
              </p>
              <p className="mb-tx">
                当前是 MOCK 模式，评委发言均为录制回放，只能用内置样例：<b>原版</b>走完整质询 → 报告，
                <b>改后</b>是同一份材料按报告建议改过一版，用来走「改完材料再看一次」。
                上传别的材料没有回放剧本，服务端会直接拒绝并说明原因。
              </p>
              {/* 不能只拦住却不给下一步：演示模式必须给明确的入口 */}
              <div className="mb-next">
                {demoSamples.length > 0 ? (
                  <div className="mb-samples">
                    {demoSamples.map((s) => (
                      <div className={`mb-sample${s.missing ? ' is-missing' : ''}`} key={s.slot}>
                        <span className="mb-doc">
                          <b>{s.label}</b>
                          {s.missing ? (
                            <> · 未灌库（跑一次 <code>npm run demo</code>）</>
                          ) : (
                            <>
                              {' · '}
                              {s.claims} 条质疑点 · {s.chars} 字
                              {s.pages !== null && s.pages !== undefined ? ` · ${s.pages} 页` : ''}
                            </>
                          )}
                        </span>
                        {s.missing || !s.docId ? null : (
                          <a className="btn" href={docUrl(s.docId)} style={{ textDecoration: 'none' }}>
                            {s.slot === 1 ? '用改后样例开始 →' : '用内置样例开始 →'}
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                ) : demoDoc ? (
                  // 清单接口没给出来（旧服务）时的兜底：至少保住原版这一个入口
                  <>
                    <span className="mb-doc">
                      {demoDoc.name} · {demoDoc.pages !== null ? `${demoDoc.pages} 页` : '无物理页'} /{' '}
                      {demoDoc.chars} 字 · {demoDoc.claims} 条质疑点
                    </span>
                    <a className="btn" href={docUrl(demoDoc.docId)} style={{ textDecoration: 'none' }}>
                      用内置样例开始 →
                    </a>
                  </>
                ) : demoErr ? (
                  <span className="mb-doc is-err">{demoErr}</span>
                ) : (
                  <span className="mb-doc">正在查找内置样例…</span>
                )}
              </div>
            </div>
          )}

          <div
            className={`drop${hot ? ' hot' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setHot(true);
            }}
            onDragLeave={() => setHot(false)}
            onDrop={(e) => {
              onDrop(e);
            }}
            onClick={() => !busy && inputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') inputRef.current?.click();
            }}
          >
            <p className="hint">
              {mockMode
                ? busy
                  ? `正在解析… ${pct}%`
                  : '把 PDF 或 DOCX 拖到这里（演示模式下只接受两份内置样例）'
                : busy
                  ? `正在解析… ${pct}%`
                  : '把 PDF 或 DOCX 拖到这里'}
            </p>
            <p className="sub">
              {mockMode
                ? '演示模式：选到别的文件会被服务端拒绝并说明原因 · 也可直接用上方入口'
                : '支持 .pdf / .docx · 单文件 ≤ 20MB · PPTX 暂不支持'}
            </p>
            <input
              ref={inputRef}
              type="file"
              accept=".pdf,.docx,application/pdf"
              hidden
              onChange={(e) => onPick(e.target.files)}
            />
            {busy && (
              <div className="bar" style={{ marginTop: 20 }}>
                <i style={{ width: `${pct}%` }} />
              </div>
            )}
          </div>

          {fail && (
            <div className="err">
              <span className="code">{fail.code}</span>
              {fail.message}
            </div>
          )}

          {doc && (
            <>
              <div className="stat">
                <span>
                  已解析 <b>{doc.pages ?? '—'}</b> 页 / <b>{doc.blocks}</b> 块
                </span>
                <span>
                  字符 <b>{doc.chars}</b>
                </span>
                <span>{MODE_LABEL[doc.mode] ?? doc.mode}</span>
                <span>{DENSITY_LABEL[doc.density] ?? doc.density}</span>
              </div>

              {doc.density === 'thin' && (
                <div className="err" style={{ borderLeftColor: 'var(--line-2)', background: 'var(--paper-2)' }}>
                  <span className="code" style={{ color: 'var(--muted)' }}>材料信息密度偏低</span>
                  这份材料能被追问的原文不多。后续会切换成「通用答辩问题」口径提出质疑，
                  这类质疑没有可引用原文，会显式标成「缺失」而不是编一句引用。
                </div>
              )}

              <div className="preview">
                <p className="hd">前 3 块原文预览 · 溯源的最小单位</p>
                {doc.preview.map((b) => (
                  <div className="blk" key={b.idx}>
                    <p className="where">
                      {b.page !== null ? `P${b.page}` : b.section ?? '无章节'}
                      {' · '}BLOCK {b.idx}
                    </p>
                    <p>{b.text}</p>
                  </div>
                ))}
                <div style={{ padding: '4px 20px 18px' }}>
                  <a
                    className="btn"
                    href={docUrl(doc.docId)}
                    style={{ textDecoration: 'none', display: 'inline-block' }}
                  >
                    {reviseFrom ? '进入质疑点抽取（改后重审）→' : '进入质疑点抽取 →'}
                  </a>
                </div>
              </div>
            </>
          )}
        </div>

        {/*
          「已接入的材料」列表。
          【2026-12-13 W4：演示模式下隐藏】加了改后样例之后，库里常驻两份样例，
          这个列表就会多出两行，而它们与上方 .mb-samples 的两个入口**完全重复**——
          同一件事讲两遍，代价是 /upload 首屏 scrollH 从 783 涨到 825（超 42px，
          probe-viewport 判红）。首屏可容性是录屏与评委第一眼的硬指标，
          所以演示模式下不显示；真实模式必须保留（那里真的要按 id 挑材料）。
        */}
        {docs.length > 0 && !mockMode && (
          <div className="frame list">
            <p className="hd">已接入的材料</p>
            {docs.map((d) => (
              <Link
                className="row"
                key={d.id}
                href={docUrl(d.id)}
                title="打开材料，继续质询或查看原文"
              >
                <span className="nm">{d.name}</span>
                <span className="mt">
                  {d.pages !== null ? `${d.pages}P` : 'FLOW'} · {d.chars}字 · {d.density}
                </span>
                <span className="go" aria-hidden="true">→</span>
              </Link>
            ))}
          </div>
        )}
      </main>
    </>
  );
}
