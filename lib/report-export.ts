// lib/report-export.ts —— 把一份已经落库的报告排成可离线阅读的 Markdown。
//
// 【边界】
// - 只做展示层排版：不调用模型、不重算风险分、不写数据库。
// - 两个总览分只取 context.overallRisk / overallPerf；分差只取 delta 的已保存字段。
// - 所有模型 / 用户 / 文档文本按纯文本转义，防止导出文件里出现意外的标题、链接或 HTML。
// - 人工复核只反映导出时服务端已保存的结论；未保存过的条目仍是「未复核」。

type ExportVerdict = 'solved' | 'partial' | 'open' | 'unreviewed';

export type ExportLocator = {
  blockIdx?: number | null;
  page?: number | null;
  section?: string | null;
  quote?: string;
  kind?: string;
  scope?: string | null;
  verified?: 0 | 1 | null;
};

export type ExportMaterialRisk = {
  dimension?: string;
  label?: string;
  risk_score?: number | null;
  claims?: number;
  absence?: number;
  scored?: number;
  pending?: number;
  covered?: boolean;
  scoredCovered?: boolean;
  askedInSession?: boolean;
  comment?: string;
  locators?: ExportLocator[];
};

export type ExportPerformance = {
  dimension?: string;
  label?: string;
  score?: number | null;
  comment?: string;
  covered?: boolean;
};

export type ExportHighRisk = {
  claimId?: string;
  dimension?: string;
  risk?: number;
  verified?: 0 | 1 | null;
  locatorKind?: string;
  scope?: string | null;
  scopeValid?: boolean;
  actionable?: boolean;
  question?: string;
  why?: string;
  suggestion?: string;
  quote?: string;
  section?: string | null;
  page?: number | null;
  blockIdx?: number;
  text?: string;
};

type ExportClaim = { text?: string; dimension?: string; risk?: number };
type ExportRiskChange = { text?: string; prevRisk?: number; nowRisk?: number };

export type ExportDelta = {
  kind?: 'drill' | 'revise' | string;
  risk?: Array<{ dimension?: string; prev?: number; now?: number; dir?: number }>;
  perf?: Array<{ dimension?: string; prev?: number; now?: number; dir?: number }>;
  claims?: {
    prevTotal?: number;
    nowTotal?: number;
    kept?: number;
    added?: ExportClaim[];
    removed?: ExportClaim[];
    riskUp?: ExportRiskChange[];
    riskDown?: ExportRiskChange[];
    absenceFilled?: number;
    absenceIntroduced?: number;
    addedTotal?: number;
    removedTotal?: number;
    riskUpTotal?: number;
    riskDownTotal?: number;
  };
  caliberMismatch?: boolean;
  prevOverall?: number | null;
  nowOverall?: number | null;
  comparable?: number;
  changed?: number;
};

export type ExportReport = {
  ok?: boolean;
  reportId?: string;
  degraded?: boolean;
  material_risk?: ExportMaterialRisk[];
  performance?: ExportPerformance[];
  coverage?: {
    risk?: { covered?: number; total?: number };
    perf?: { covered?: number; total?: number };
    note?: string;
    askedDimensions?: string[];
    absentDimensions?: string[];
  } | null;
  high_risk?: ExportHighRisk[];
  advice?: string;
  delta?: ExportDelta | null;
  context?: {
    sessionId?: string;
    docId?: string;
    docName?: string;
    mode?: string;
    modeLabel?: string;
    state?: string;
    endedAt?: string | null;
    judgeCount?: number;
    mains?: number;
    mainsPlanned?: number;
    personaName?: string;
    personas?: Array<{ name?: string }>;
    trajectory?: ExportTrajectory[];
    drillFrom?: string | null;
    overallRisk?: number | null;
    overallPerf?: number | null;
    totals?: { scored?: number; pending?: number; caliber?: string };
    mock?: boolean | null;
    reportSource?: 'mock' | 'real' | 'template' | 'unknown';
    reviews?: Array<{ claimKey?: string; verdict?: string }>;
  } | null;
};

type ExportTrajectory = {
  turnId?: string;
  seq?: number;
  round?: number;
  kind?: string;
  personaName?: string;
  dimension?: string | null;
  question?: string;
  answer?: string | null;
  score?: number | null;
  gaps?: unknown[];
  verifiedOk?: number | null;
  claimId?: string | null;
  blockIdx?: number | null;
  page?: number | null;
  section?: string | null;
  quote?: string;
  locatorKind?: string | null;
};

export type ExportOptions = {
  /** 导出时刻，ISO 字符串。省略时不在文件里写时间，方便测试与可复现。 */
  exportedAt?: string;
  /** 预演站点 origin；提供后，高风险条目附上可点回原文的链接。 */
  origin?: string;
};

const DIM_CN: Record<string, string> = {
  logic: '逻辑链',
  evidence: '证据',
  depth: '技术深度',
  expression: '表达',
};

const VERDICT_LABEL: Record<ExportVerdict, string> = {
  solved: '已解决',
  partial: '部分解决',
  open: '仍未解决',
  unreviewed: '未复核',
};

const CALIBER_TEXT: Record<string, string> = {
  v1: 'v1（历史口径；不与后续口径比较风险分）',
  'v2-verified-only': 'v2-verified-only（只计已核验引文；待核验不计分）',
  'v3-scope-checked': 'v3-scope-checked（只计已核验引文与合法缺失范围；待核验不计分）',
};

function textOf(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function numText(v: unknown, unit = ''): string {
  return typeof v === 'number' && Number.isFinite(v) ? `${v}${unit}` : '未出分';
}

/**
 * 把任意模型 / 文档文本转成不会触发 Markdown 结构的纯文本。
 * 逐行处理：先转义 HTML，再转义行内标记与行首块级标记；换行保留为硬换行。
 */
export function escapeMarkdownText(value: unknown): string {
  const normalized = textOf(value).replace(/\r\n?/g, '\n');
  return normalized
    .split('\n')
    .map((raw) => {
      let line = raw
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\\/g, '\\\\')
        .replace(/([*_`\[\]~|])/g, '\\$1');
      // ATX 标题的 # 可以连续出现（## 标题），逐个转义，避免只转义第一个后仍被识别为标题。
      line = line.replace(/^(\s{0,3})(#{1,6})(?=\s|$)/, (_m, lead: string, hashes: string) => (
        lead + hashes.replace(/#/g, '\\#')
      ));
      line = line.replace(/^(\s{0,3})([>+-])(?=\s|$)/, '$1\\$2');
      line = line.replace(/^(\s*)(\d+)([.)])(?=\s)/, '$1$2\\$3');
      return line;
    })
    .join('  \n');
}

function inlineText(value: unknown): string {
  return escapeMarkdownText(textOf(value).replace(/\s+/g, ' ').trim());
}

function dimLabel(dimension: unknown, fallbackLabel?: unknown): string {
  const id = textOf(dimension);
  return inlineText(textOf(fallbackLabel) || DIM_CN[id] || id || '未标注维度');
}

function trailOf(text: string): string {
  // 保留每行末尾的两个空格：那是 Markdown 的硬换行，删掉会把模型输出挤成一段。
  return text.replace(/\n+$/g, '');
}

type DeepLink = { href: string | null; route: string; local: boolean };
type ExportOrigin = { base: string; local: boolean };

/**
 * 判断导出时的页面 origin 是否只在本机/内网可达。
 *
 * 这不是安全边界，只决定离线 Markdown 的排版：把只在本机存在的地址写成
 * 可点击的 http://127.0.0.1 链接，发给评委后通常只会打开一个报错页。
 */
function originInfo(origin: string | undefined): ExportOrigin | null {
  if (!origin || !/^https?:\/\/[^\s()<>]+$/i.test(origin)) return null;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const local =
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.lan') ||
    host.endsWith('.internal') ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1' ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  return { base: origin.replace(/\/+$/, ''), local };
}

function deepLinkOf(origin: string | undefined, docId: string | undefined, claimId: string | undefined, dim: string | undefined): DeepLink | null {
  if (!origin || !docId || !claimId) return null;
  const info = originInfo(origin);
  if (!info) return null;
  const d = encodeURIComponent(dim || 'logic');
  const c = encodeURIComponent(claimId);
  const route = `/doc/${encodeURIComponent(docId)}?dim=${d}&claim=${c}#claim-${c}`;
  // 把不可公网访问的 origin 降级为纯代码格式的站内路径，不写成失效的超链接。
  return { href: info.local ? null : `${info.base}${route}`, route, local: info.local };
}

function emitDeepLink(p: (line?: string) => void, link: DeepLink | null): void {
  if (!link) return;
  if (link.href) p(`- 在预演中定位原文：${link.href}`);
  else p(`- 在预演中定位原文（本机路径，需启动预演）：\`${link.route}\``);
}

function verificationLabel(h: ExportHighRisk): string {
  if (h.verified === 1) return '已核验（逐字命中原文）';
  if (h.verified === 0 || h.scopeValid === false) return '待核验（不计入风险分）';
  if (h.locatorKind === 'absence') {
    if (h.scopeValid === true) return '缺失类（检索范围已核验）';
    if (h.scopeValid === false) return '待核验（检索范围未通过校验，不计分）';
    return '缺失类（请人工核对检索范围）';
  }
  return '校验状态未知';
}

/**
 * 把报告排成 Markdown。相同输入与选项必须得到相同输出。
 * 注意：即使 material_risk 里面有格子，也绝不用格子重算总览分。
 */
export function reportToMarkdown(report: ExportReport, options: ExportOptions = {}): string {
  const out: string[] = [];
  const p = (line = '') => out.push(line);
  const ctx = report.context ?? null;
  const risk = report.material_risk ?? [];
  const perf = report.performance ?? [];
  const high = report.high_risk ?? [];
  const delta = report.delta ?? null;
  const docId = textOf(ctx?.docId);
  const reportId = textOf(report.reportId ?? ctx?.sessionId);
  const verdictByKey = new Map<string, ExportVerdict>();
  for (const r of ctx?.reviews ?? []) {
    if (typeof r.claimKey !== 'string') continue;
    if (r.verdict === 'solved' || r.verdict === 'partial' || r.verdict === 'open' || r.verdict === 'unreviewed') {
      verdictByKey.set(r.claimKey, r.verdict);
    }
  }
  const reviewOf = (text: string): string => {
    const key = text.replace(/[\s\p{P}\p{S}]/gu, '');
    return VERDICT_LABEL[verdictByKey.get(key) ?? 'unreviewed'];
  };

  p('# 预演 · 答辩风险报告');
  p();
  p(`- 材料：${inlineText(ctx?.docName ?? '（未附材料名）')}`);
  if (ctx) {
    p(`- 场次：${inlineText(ctx.modeLabel || ctx.mode || '未标注')} · 主问 ${numText(ctx.mains, '')} / ${numText(ctx.mainsPlanned, '')} · 评委 ${numText(ctx.judgeCount, ' 位')}`);
    if (ctx.endedAt) p(`- 报告结束时间（原始记录）：${inlineText(ctx.endedAt)}`);
  } else {
    p('- 说明：原会话上下文缺失，本文件只导出报告本身，不含审议轨迹与复核状态。');
  }
  if (report.degraded) {
    p('- 注意：报告模型调用失败，本文由服务端聚合与模板生成。');
  }
  p();
  p('> **读前必读：两个分数方向相反。**');
  p('> ');
  p('> - **材料风险（0–100）越高越危险**：由服务端从质疑点聚合，衡量材料，不衡量你。');
  p('> - **临场表现（0–100）越高越好**：衡量你这一场的回答，不替材料风险背书。');
  p('> - 未核验的引文或范围不计入风险分，但**不等于零风险**；请按原文核对。');
  if (ctx) {
    p();
    if (ctx.mock) p('> **MOCK 演示模式**：报告评语来自固定回放，示例评分不评价你的实际回答。');
    else if (ctx.mock === false) p('> 报告评语由实时模型生成，请结合实际材料复核。');
    else if (ctx.reportSource === 'template') p('> 模型评语不可用，报告使用本地模板。');
    else p('> 历史报告未记录评语来源，无法确认是否使用实时模型。');
  }
  p();

  // ── 总览 ────────────────────────────────────────────────
  p('## 总览');
  p();
  const totalClaims = risk.reduce((sum, r) => sum + (typeof r.claims === 'number' ? r.claims : 0), 0);
  p(`- **材料风险（越高越危险）**：${numText(ctx?.overallRisk, ' / 100')}`);
  p(`- **临场表现（越高越好）**：${numText(ctx?.overallPerf, ' / 100')}`);
  if (ctx?.totals) {
    const scored = numText(ctx.totals.scored, ' 条');
    const pending = numText(ctx.totals.pending, ' 条');
    p(`- 计数：计分 ${scored} · 待核验 ${pending} · 共 ${totalClaims} 条质疑点`);
    if (ctx.totals.caliber) {
      p(`- 计分口径：${inlineText(CALIBER_TEXT[ctx.totals.caliber] ?? ctx.totals.caliber)}`);
    }
  } else if (risk.length > 0) {
    p(`- 质疑点合计：${totalClaims} 条（旧报告未附计分条数）`);
  }
  if (report.coverage) {
    if (report.coverage.note) p(`- 覆盖说明：${inlineText(report.coverage.note)}`);
    if (report.coverage.absentDimensions && report.coverage.absentDimensions.length > 0) {
      p(`- 本场未覆盖的维度：${report.coverage.absentDimensions.map((d) => inlineText(DIM_CN[d] ?? d)).join('、')}`);
    }
  }
  p();

  // ── 材料风险 ────────────────────────────────────────────
  p('## 一、材料风险（越高越危险）');
  p();
  if (risk.length === 0) {
    p('本报告没有材料风险分项数据。');
    p();
  }
  for (const r of risk) {
    const label = dimLabel(r.dimension, r.label);
    p(`### ${label}`);
    p();
    if (typeof r.risk_score === 'number' && Number.isFinite(r.risk_score)) {
      p(`**风险：${r.risk_score} / 100（越高越危险）**`);
      const scoredLine = typeof r.scored === 'number' ? r.scored : (r.claims ?? 0);
      const bits = [`${scoredLine} 条计分`];
      if (typeof r.pending === 'number' && r.pending > 0) bits.push(`${r.pending} 条待核验`);
      bits.push(`共 ${r.claims ?? scoredLine} 条质疑点`);
      if ((r.absence ?? 0) > 0) bits.push(`其中 ${r.absence} 条可补缺失`);
      p(`- 计数：${bits.join(' · ')}`);
      if (r.askedInSession === false) p('- 覆盖：本场未问到这一维（切 full 档可覆盖）');
    } else if ((r.claims ?? 0) === 0) {
      p('**风险：未出分（材料无此维质疑点）**');
    } else {
      p(`**风险：未出分 · ${r.claims} 条均未核验**`);
      p('- 未核验不等于零风险：这些质疑点未进入风险分的分子与分母，请先核对原文。');
      if (r.askedInSession === false) p('- 覆盖：本场未问到这一维（切 full 档可覆盖）');
    }
    if (textOf(r.comment).trim()) {
      p();
      p('**评语**');
      p();
      p(trailOf(escapeMarkdownText(r.comment)));
    }
    if ((r.locators ?? []).length > 0) {
      p();
      p('**出处与核验状态**');
      p();
      for (const l of r.locators ?? []) {
        if (l.kind === 'absence') {
          const scope = inlineText(l.scope || l.section || '未标注范围');
          p(`- 缺失类 · 检索范围：${scope}（没有可引用的原句）`);
        } else {
          const where = [`BLOCK ${l.blockIdx ?? '?'}`];
          if (typeof l.page === 'number') where.push(`P${l.page}`);
          if (l.section) where.push(`§ ${inlineText(l.section)}`);
          const check = l.verified === 1 ? '逐字命中' : l.verified === 0 ? '未命中' : '校验状态未知';
          const quote = textOf(l.quote) ? `：${inlineText(l.quote)}` : '';
          p(`- ${where.join(' · ')} · ${check}${quote}`);
        }
      }
    }
    p();
  }

  // ── 临场表现 ────────────────────────────────────────────
  p('## 二、临场表现（越高越好）');
  p();
  if (perf.length === 0) {
    p('本报告没有临场表现分项数据。');
    p();
  }
  for (const item of perf) {
    const label = dimLabel(item.dimension, item.label);
    p(`### ${label}`);
    p();
    if (typeof item.score === 'number' && Number.isFinite(item.score)) {
      p(`**得分：${item.score} / 100（越高越好）**`);
      p('- 衡量你的回答，不衡量材料；不与材料风险分共口径。');
    } else {
      p('**得分：本场未问到（未出分）**');
    }
    if (textOf(item.comment).trim()) {
      p();
      p(trailOf(escapeMarkdownText(item.comment)));
    }
    p();
  }

  // ── 高风险清单 ──────────────────────────────────────────
  p('## 三、高风险清单（按危险程度排序）');
  p();
  if (high.length === 0) {
    p('本报告没有高风险条目。');
    p();
  }
  high.forEach((h, i) => {
    const label = dimLabel(h.dimension);
    p(`### ${String(i + 1).padStart(2, '0')} · ${label} · 风险 ${numText(h.risk, '/5')}`);
    p();
    p(`- 校验：${verificationLabel(h)}`);
    if (h.actionable) p('- 行动：请复核缺失内容');
    const where: string[] = [];
    if (h.section) where.push(inlineText(h.section));
    if (typeof h.page === 'number') where.push(`P${h.page}`);
    if (typeof h.blockIdx === 'number' && h.blockIdx >= 0) where.push(`BLOCK ${h.blockIdx}`);
    if (textOf(h.scope)) where.push(`检索范围：${inlineText(h.scope)}`);
    if (where.length > 0) p(`- 原文位置：${where.join(' · ')}`);
    const link = deepLinkOf(options.origin, docId, h.claimId, h.dimension);
    emitDeepLink(p, link);
    p();
    if (textOf(h.text).trim()) {
      p('**质疑点**');
      p();
      p(trailOf(escapeMarkdownText(h.text)));
      p();
    }
    const blocks: Array<[string, string | undefined]> = [
      ['评委可能会问', h.question],
      ['为什么会崩', h.why],
      ['改材料怎么改', h.suggestion],
    ];
    for (const [heading, value] of blocks) {
      if (!textOf(value).trim()) continue;
      p(`**${heading}**`);
      p();
      p(trailOf(escapeMarkdownText(value)));
      p();
    }
    if (!h.actionable && textOf(h.quote).trim()) {
      p('**原文引用**');
      p();
      p(`> ${trailOf(escapeMarkdownText(h.quote)).replace(/\n/g, '\n> ')}`);
      p();
    }
  });

  // ── 总建议 ──────────────────────────────────────────────
  if (textOf(report.advice).trim()) {
    p('## 四、下一步建议');
    p();
    p(trailOf(escapeMarkdownText(report.advice)));
    p();
  }

  // ── 两场对比 ────────────────────────────────────────────
  if (delta && typeof delta === 'object') {
    if (delta.kind === 'revise') {
      p('## 五、材料风险分差（改后重审）');
      p();
      p('> 风险分**负值表示风险下降**，是改善方向；改稿效果仍需核对原文。');
      p();
      if (delta.caliberMismatch) {
        p('两份报告采用不同的引文或缺失范围计分规则。本文件**不给风险分差**——这是口径变更，不是材料改善。下方「质疑点增删」仍可按文本对齐比较。');
        p();
      } else {
        const hasPrev = typeof delta.prevOverall === 'number';
        const hasNow = typeof delta.nowOverall === 'number';
        if (hasPrev || hasNow) {
          let overall = `- 全部材料风险：${numText(delta.prevOverall)} → ${numText(delta.nowOverall)}`;
          if (hasPrev && hasNow) {
            const diff = (delta.nowOverall as number) - (delta.prevOverall as number);
            overall += `（${diff > 0 ? '+' : ''}${diff}）`;
          }
          p(overall);
        }
        const rows = delta.risk ?? [];
        if (typeof delta.comparable === 'number') {
          const changed = delta.changed ?? rows.length;
          let line = `- 可比性：两侧都有有效分数的维度 ${delta.comparable}/4，其中 ${changed} 个发生变化`;
          if (changed < delta.comparable) line += `（其余 ${delta.comparable - changed} 个分数没变，不是不可比）`;
          p(line);
        }
        for (const r of rows) {
          const diff = (r.now ?? 0) - (r.prev ?? 0);
          const direction = diff < 0 ? '风险下降' : diff > 0 ? '风险上升' : '分数没变';
          p(`- ${dimLabel(r.dimension)}：${numText(r.prev)} → ${numText(r.now)}（${diff > 0 ? '+' : ''}${diff}，${direction}）`);
        }
      }
      p();
      if (delta.claims) {
        const c = delta.claims;
        p('### 质疑点增删');
        p();
        let sum = `- 质疑点：${numText(c.prevTotal)} → ${numText(c.nowTotal)} 条 · 两场都还在 ${numText(c.kept)} 条`;
        if ((c.absenceFilled ?? 0) > 0) sum += ` · 由缺失类变为可引原文 ${c.absenceFilled} 条`;
        if ((c.absenceIntroduced ?? 0) > 0) sum += ` · 反而引不出原文 ${c.absenceIntroduced} 条`;
        p(sum);
        p();
        const groups: Array<{
          title: string;
          total: number;
          items: Array<{ text: string; detail?: string; review?: boolean }>;
          empty: string;
        }> = [
          {
            title: '本次未再检出',
            total: c.removedTotal ?? (c.removed ?? []).length,
            items: (c.removed ?? []).map((x) => ({
              text: textOf(x.text),
              detail: DIM_CN[textOf(x.dimension)] ?? textOf(x.dimension),
              review: true,
            })),
            empty: '系统只能说本轮未再检出，不能替人宣布已解决；每条的人工复核见下。',
          },
          {
            title: '新出现',
            total: c.addedTotal ?? (c.added ?? []).length,
            items: (c.added ?? []).map((x) => ({
              text: textOf(x.text),
              detail: DIM_CN[textOf(x.dimension)] ?? textOf(x.dimension),
            })),
            empty: '',
          },
          {
            title: '风险下调',
            total: c.riskDownTotal ?? (c.riskDown ?? []).length,
            items: (c.riskDown ?? []).map((x) => ({
              text: textOf(x.text),
              detail: typeof x.prevRisk === 'number' && typeof x.nowRisk === 'number' ? `${x.prevRisk} → ${x.nowRisk}` : undefined,
            })),
            empty: '',
          },
          {
            title: '风险上调',
            total: c.riskUpTotal ?? (c.riskUp ?? []).length,
            items: (c.riskUp ?? []).map((x) => ({
              text: textOf(x.text),
              detail: typeof x.prevRisk === 'number' && typeof x.nowRisk === 'number' ? `${x.prevRisk} → ${x.nowRisk}` : undefined,
            })),
            empty: '',
          },
        ];
        for (const g of groups) {
          if (g.total <= 0) continue;
          const missing = g.total - g.items.length;
          let title = `#### ${g.title} ${g.total} 条`;
          if (missing > 0) title += `（原始报告只保留前 ${g.items.length} 条；其余 ${missing} 条未保存明细）`;
          p(title);
          p();
          if (g.empty) p(`> ${g.empty}`);
          if (g.empty) p();
          for (const item of g.items) {
            let line = `- ${g.title === '本次未再检出' ? '本次未再检出' : ''}`.trimEnd();
            const pieces: string[] = [];
            if (item.detail) pieces.push(`[${inlineText(item.detail)}]`);
            pieces.push(inlineText(item.text || '（无文本）'));
            if (item.review) pieces.push(`人工复核：${reviewOf(item.text)}`);
            line += `${line ? ' ' : '- '}${pieces.join(' · ')}`;
            p(line);
          }
          p();
        }
      }
    } else if (delta.kind === 'drill') {
      p('## 五、临场表现分差（同一材料复练）');
      p();
      p('> 临场表现**正值表示提升**。本场只比临场表现，不比较材料风险。');
      p();
      const rows = delta.perf ?? [];
      if (rows.length === 0) {
        p('两场没有可比的表现分维度。');
      }
      for (const r of rows) {
        const diff = (r.now ?? 0) - (r.prev ?? 0);
        const direction = diff > 0 ? '表现提升' : diff < 0 ? '表现下降' : '分数没变';
        p(`- ${dimLabel(r.dimension)}：${numText(r.prev)} → ${numText(r.now)}（${diff > 0 ? '+' : ''}${diff}，${direction}）`);
      }
      p();
    }
  }

  // ── 审议轨迹 ────────────────────────────────────────────
  const trajectory = ctx?.trajectory ?? [];
  if (ctx && trajectory.length > 0) {
    p('## 六、审议轨迹');
    p();
    trajectory.forEach((t, i) => {
      const bits = [inlineText(t.personaName || '评委')];
      if (t.kind === 'followup') bits.push('追问');
      if (t.dimension) bits.push(dimLabel(t.dimension));
      if (typeof t.score === 'number') bits.push(`${t.score}/5`);
      p(`### ${String(typeof t.seq === 'number' ? t.seq : i + 1).padStart(2, '0')} · ${bits.join(' · ')}`);
      p();
      if (t.verifiedOk === 0) p('- 校验：出处未命中，请人工核对');
      const where: string[] = [];
      if (t.section) where.push(inlineText(t.section));
      if (typeof t.page === 'number') where.push(`P${t.page}`);
      if (typeof t.blockIdx === 'number' && t.blockIdx >= 0) where.push(`BLOCK ${t.blockIdx}`);
      if (textOf(t.quote)) where.push(`引用：${inlineText(t.quote)}`);
      if (where.length > 0) p(`- 关联出处：${where.join(' · ')}`);
      const link = deepLinkOf(options.origin, docId, t.claimId ?? undefined, t.dimension ?? undefined);
      emitDeepLink(p, link);
      if (where.length > 0 || link) p();
      p('**问题**');
      p();
      p(trailOf(escapeMarkdownText(t.question)));
      p();
      p('**你的回答**');
      p();
      p(t.answer === null || t.answer === undefined || t.answer === '' ? '（未作答）' : trailOf(escapeMarkdownText(t.answer)));
      p();
    });
  }

  // ── 导出说明 ────────────────────────────────────────────
  p('---');
  p();
  p('## 导出说明');
  p();
  if (reportId) p(`- 报告 / 会话 ID：${inlineText(reportId)}`);
  if (ctx?.drillFrom) p(`- 复练来源场次：${inlineText(ctx.drillFrom)}`);
  if (options.exportedAt) p(`- 导出时间：${inlineText(options.exportedAt)}`);
  p('- 本文件是页面从已保存报告排出的可读副本：不重新调用模型、不重新判分、不改写原报告。');
  p('- 总览分与两场分差只取报告保存时的数字；未核验条目不应被读作已证实结论。');
  p('- 人工复核反映导出时服务端已保存的结论；未保存过的条目保持「未复核」。');
  const exportOrigin = originInfo(options.origin);
  if (exportOrigin?.local) {
    p('- 本文件可离线阅读；本机预演地址已写成站内路径，不会变成失效的 localhost 超链接。');
    p('- 如需核验原文，请在本机启动预演后打开上方路径，或直接回到原报告点开引用。');
  } else {
    p('- 如需核验原文，请回到预演原报告点开引用，或使用上方“在预演中定位原文”的链接。');
  }
  if (ctx?.mock) p('- MOCK 演示模式：本报告来自内置样例回放，不是实时模型输出。');
  p();

  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

/** 下载文件名：去掉各平台文件系统不允许的字符，不把材料名直接拼进路径。 */
export function exportFilenameOf(report: ExportReport): string {
  const rawName = textOf(report.context?.docName) || '答辩风险报告';
  const safeName = Array.from(
    rawName
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
      .replace(/\.{2,}/g, '.')
      .replace(/\s+/g, ' ')
      .trim(),
  )
    .slice(0, 40)
    .join('')
    .replace(/[. -]+$/g, '') || '报告';
  const id = textOf(report.reportId ?? report.context?.sessionId)
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 8);
  return `预演-${safeName}${id ? `-${id}` : ''}.md`;
}
