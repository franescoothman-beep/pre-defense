// lib/locator.ts —— 锚点机检（纯函数）
// quote 类：逐字命中（归一化后 includes），失败在 ±2 块邻域重试一次
// absence 类：不机检，改为校验 scope 是否落在本文档有效范围内
import { norm, hits } from './normalize';
import type { Block } from './parse';

export type LocatorKind = 'quote' | 'absence';

export type Locator = {
  blockIdx: number;
  page: number | null;
  section: string | null;
  quote: string;
  kind: LocatorKind;
  scope?: string;
};

export type VerifyResult = {
  verified: 0 | 1 | null; // quote：1/0；absence：null（不参与逐字机检）
  resolvedBlockIdx: number;
  /** 邻域重试是否生效（写进 ai-log 与评测，诊断 prompt 质量） */
  movedBy: number;
  reason: string;
};

const MIN_QUOTE = 8;
const MAX_QUOTE = 60;
const NEIGHBOR = 2;

/** quote 类：校验长度 → 原地命中 → ±2 邻域 → 失败标 0（保留数据，不丢） */
export function verifyQuote(blocks: Block[], blockIdx: number, quote: string): VerifyResult {
  if (!quote || quote.length < MIN_QUOTE) {
    return { verified: 0, resolvedBlockIdx: blockIdx, movedBy: 0, reason: `quote 过短(<${MIN_QUOTE})` };
  }
  if (quote.length > MAX_QUOTE) {
    return { verified: 0, resolvedBlockIdx: blockIdx, movedBy: 0, reason: `quote 过长(>${MAX_QUOTE})` };
  }
  if (blockIdx < 0 || blockIdx >= blocks.length) {
    return { verified: 0, resolvedBlockIdx: blockIdx, movedBy: 0, reason: 'block_idx 越界' };
  }

  if (hits(blocks[blockIdx].text, quote)) {
    return { verified: 1, resolvedBlockIdx: blockIdx, movedBy: 0, reason: '原地命中' };
  }

  for (let d = 1; d <= NEIGHBOR; d++) {
    for (const cand of [blockIdx - d, blockIdx + d]) {
      if (cand < 0 || cand >= blocks.length) continue;
      if (hits(blocks[cand].text, quote)) {
        return { verified: 1, resolvedBlockIdx: cand, movedBy: d, reason: `邻域命中(${d > 0 ? (cand < blockIdx ? '-' : '+') + d : 0})` };
      }
    }
  }

  // 整篇兜底：模型偶尔给对句子但给错块号，这仍然算"可溯源"
  for (let i = 0; i < blocks.length; i++) {
    if (i === blockIdx) continue;
    if (hits(blocks[i].text, quote)) {
      return { verified: 1, resolvedBlockIdx: i, movedBy: i - blockIdx, reason: '全篇兜底命中' };
    }
  }

  return { verified: 0, resolvedBlockIdx: blockIdx, movedBy: 0, reason: '未命中' };
}

/**
 * absence 类：不比对文字，校验「我查过这一段」的声明是否成立
 *
 * 【scope 的匹配方向必须反过来，这一点踩过一次】
 * 模型给的 scope 通常比章节名**更长**，例如：
 *   scope  = "2. 数据与方法：三所学校的办学性质、生源结构与年级分布"
 *   章节   = "2. 数据与方法"
 * 曾经写成 `norm(b.section).includes(norm(scope))` —— 拿章节名去包含 scope，
 * 因为 scope 更长，永远 false → 一条明明合法的 absence 被判成"未落在已知章节"。
 * 正确的方向是 `scope.includes(章节名)`：看 scope 里有没有出现某个已知章节名。
 *
 * 【比对时必须**去掉全部空白**，这一点又踩了一次】
 * 上面改了方向之后仍然误判，第二个真实样本：
 *   章节 = "2. 数据与方法"（norm 后仍带一个空格）
 *   scope = "考生回答及原文2.数据与方法中三校各年级条数分布"（无空格）
 * "含空格" 不包含 "不含空格" → 仍然 false。
 * 中文材料里"2. 数据与方法"和"2.数据与方法"是同一种东西，
 * 空格只是排版差异，跟 quote 机检是同一个道理（见 normalize.ts 的 hits）。
 * 所以这里也统一用 strip-whitespace 后再比对。
 */
export function verifyAbsence(blocks: Block[], scope: string | undefined, blockIdx: number): VerifyResult {
  if (!scope || !norm(scope)) {
    return { verified: null, resolvedBlockIdx: blockIdx, movedBy: 0, reason: 'absence 缺少 scope' };
  }
  if (blockIdx < 0 || blockIdx >= blocks.length) {
    return { verified: null, resolvedBlockIdx: blockIdx, movedBy: 0, reason: 'block_idx 越界' };
  }

  /** 去全部空白：中文材料的排版差异不该影响"这一节存不存在"的判定 */
  const strip = (s: string) => norm(s).replace(/\s+/g, '');
  const scopeFlat = strip(scope);

  // scope 太短（"1"、"2."、"第"）不足以构成"我查过某一节"的声明。
  // 【注意门槛只管 scope 一侧】章节名一侧不设长度门槛 ——
  // "摘要""引言"这类 2 字段落标题是真实存在的章节名，材料里明明白白写着，
  // 拿"太短"去拦它等于宣称"你这篇论文没有摘要"。
  // 真要防巧合，靠的是"必须真的存在这个章节"，而不是猜长度。
  if (scopeFlat.length < 2) {
    return { verified: null, resolvedBlockIdx: blockIdx, movedBy: 0, reason: 'scope 未落在已知章节' };
  }

  const known = knownSections(blocks);
  if (!scope.includes('§') && matchesAnySection(scopeFlat, known)) {
    return { verified: null, resolvedBlockIdx: blockIdx, movedBy: 0, reason: 'scope 合法' };
  }

  // ---------- §写法：解析后的每个章节块都必须真实存在 ----------
  //
  // 【2026-12-13 S2：这里原来是个旁路】
  // 旧实现 `looksLikeRange = /§/.test(scope)`：只要 scope 里出现 §，
  // 不管 § 后面写的是 §2 还是 §999，一律判"scope 合法"。
  // 结果「§999 不存在的章节」这种一眼假的声明也能通过，absence 的范围校验形同虚设。
  // 现在改成：§ 切块 → 逐块抽章节号/章节名 → 与材料真实章节比对，**全体通过才算合法**。
  if (/§/.test(scope)) {
    for (const chunk of parseScopeChunks(scope)) {
      if (!chunkExists(chunk, known)) {
        // 新 reason 保留旧前缀：rateOf 用 === 'scope 合法' 判分子，前缀不同天然不进分子；
        // 而 probe-stage4 与若干测试依赖"未落在已知章节"这个子串，带前缀能同时满足两处。
        return {
          verified: null,
          resolvedBlockIdx: blockIdx,
          movedBy: 0,
          reason: `scope 未落在已知章节：未找到 §${chunk.raw.slice(0, 20)}`,
        };
      }
    }
    return { verified: null, resolvedBlockIdx: blockIdx, movedBy: 0, reason: 'scope 合法' };
  }

  // ---------- 纯范围写法（第 40–58 页 / 3-9 节）：仍是形式校验 ----------
  //
  // 【已知局限，写进 PDF §6，不许省略】
  // flow 模式下所有 block 的 page 都是 null（没有页码信息），无从判断"文档里是否真有 58 页"；
  // 强行判"页码越界"会让所有 flow 模式材料里的 absence 全部失效。
  // 所以这里只做形式校验，并在文档里如实标注，**不声称 absence 已完全校验**。
  if (/\d+\s*[–\-~]\s*\d+/.test(scope)) {
    return { verified: null, resolvedBlockIdx: blockIdx, movedBy: 0, reason: 'scope 合法' };
  }

  return { verified: null, resolvedBlockIdx: blockIdx, movedBy: 0, reason: 'scope 未落在已知章节' };
}

/** 计分用的缺失范围判定，与 verified: null 的缺失类契约分开。 */
export function absenceScopeIsValid(blocks: Block[], scope: string | null | undefined, blockIdx: number): boolean {
  return blocks.some((block) => block.idx === blockIdx)
    && verifyAbsence(blocks, scope ?? undefined, blockIdx).reason === 'scope 合法';
}

/** 材料里真实存在的章节：`full` 是去掉空白后的完整章节名（保留章节号），`no`/`name` 是拆开后的两半 */
type KnownSection = { full: string; no: string | null; name: string };

/** 去全部空白：中文材料里"2. 数据与方法"和"2.数据与方法"是同一种东西 */
function stripWs(s: string): string {
  return norm(s).replace(/\s+/g, '');
}

/**
 * 把章节名拆成「章节号 + 章节名」。
 *
 * 材料侧的对象是 `blocks[].section`，形如 `2. 系统设计与实现`、`第三章 数据`；
 * scope 侧还要处理 `§3.2` 这种带子节号的写法（只校验顶层号，见下方 chunkExists）。
 */
function sectionIndexOf(section: string): KnownSection {
  const s = stripWs(section);
  // 阿拉伯数字层级：2. 系统设计与实现 / 3.2 实验与结果 / 4、结论
  const arabic = /^(\d+(?:\.\d+)*)[.、．,，:：]?(.*)$/u.exec(s);
  if (arabic) return { full: s, no: arabic[1], name: arabic[2] ?? '' };
  // 中文数字章：第三章 数据 —— 章号保留原样，"三"与"3"的换算不在本轮范围
  const chinese = /^第\s*([一二三四五六七八九十百\d]+)\s*[章节部分]/u.exec(s);
  if (chinese) return { full: s, no: chinese[1], name: s };
  return { full: s, no: null, name: s };
}

function knownSections(blocks: Block[]): KnownSection[] {
  return blocks
    .map((b) => stripWs(b.section ?? ''))
    .filter((name) => name.length > 0)
    .map(sectionIndexOf);
}

/**
 * 旧的 hasSection 判定（保持原方向与门槛**一字节不动**）：S2 只在它之后加分支。
 *
 * 方向一（实测最常见）：模型写的是"章节名 + 补充说明"，所以 scope 更长。
 * 方向二：模型只写了简称，此时章节名更长；要求 scope 自己够长，否则
 * scope="摘要" 会匹配到 "摘要与关键词说明" —— 那是巧合，不是真的指那一节。
 *
 * 【必须拿 `full` 比，不能拿拆出来的 `name` 比】
 * `name` 是剥掉章节号之后的纯标题（"数据与方法"），拿它做 includes 会让
 * 「2数据与方法部分」这种**确实少了句点**的写法意外通过——那是上一版实现的
 * 明确回归项（locator-scope.test.ts:44-49 钉住了它必须判非法）。
 */
function matchesAnySection(scopeFlat: string, known: KnownSection[]): boolean {
  return known.some(({ full }) => {
    if (full.length === 0) return false;
    if (scopeFlat.includes(full)) return true;
    if (scopeFlat.length >= 2 && full.includes(scopeFlat)) return true;
    return false;
  });
}

/** § 切块后的一块：原文（用于 reason）+ 解析出的章节号与章节名 */
type ScopeChunk = { raw: string; no: string | null; name: string };

/**
 * 解析 `§` 写法的一串 scope。
 *
 * 规则（S2.2 契约 2）：
 *   1. 切块：`scope.split('§').slice(1)` —— 第 0 段是 § 之前的前缀，丢弃；
 *   2. 规整：去首空白 / 去尾部连接词（、,，;；。及与和/）/ 去尾部截断词（部分/中/内/范围内/范围）；
 *   3. 抽章节号：先试阿拉伯层级，再试"第X章"，都没有就当纯文字。
 *
 * 【为什么要容忍尾部截断词】schema 给 scope 的上限是 60 字（schemas.ts:90），
 * 模型写长 scope 时会把最后一段截断成 "§3 实验与结果中" 这种半句。
 * 这不是模型编造，是输入约束造成的，所以规整后再判，而不是直接判非法。
 */
function parseScopeChunks(scope: string): ScopeChunk[] {
  return scope
    .split('§')
    .slice(1)
    .map((part) => {
      // 去首空白 + 去尾部连接词
      let s = part.trim().replace(/[\s、,，;；。及与和/]+$/u, '');
      // 去尾部截断词（长度 > 4 才做，避免把"部分"这类短章节名本身削掉）
      if (s.length > 4 && /(部分|中|内|范围内|范围)$/u.test(s)) {
        s = s.replace(/(部分|中|内|范围内|范围)$/u, '');
      }
      const { no, name } = sectionIndexOf(s);
      return { raw: part.trim(), no, name: stripWs(name) };
    });
}

/**
 * 一个 § 章节块是否真实存在。
 *
 * 【子节号只校验顶层，这是刻意的】`blocks[].section` 只有顶层章节名
 * （`2. 系统设计与实现`），没有子节层级。所以 `§3.2` 只要顶层 3 存在就合法——
 * 强行要求 `3.2` 精确存在，会让所有正常的子节引用全部失效。
 * 这条局限必须写进 PDF §6：`§2.9` 这种子节号**不校验存在性**。
 */
function chunkExists(chunk: ScopeChunk, known: KnownSection[]): boolean {
  // `§` 后无字：视为不存在（不能因为"有个 §"就算合法）
  if (!chunk.no && chunk.name.length === 0) return false;

  if (chunk.no) {
    const top = chunk.no.split('.')[0];
    const sameTop = known.filter((k) => k.no !== null && cnNum(k.no.split('.')[0]) === cnNum(top));
    if (sameTop.length === 0) return false;
    // 章节号自带说明文字（§2 系统设计与实现）：还要求名字对得上
    if (chunk.name.length >= 2) {
      return sameTop.some((k) => k.name.includes(chunk.name) || chunk.name.includes(k.name));
    }
    // §3.2 这种只有号的：顶层存在即通过
    return true;
  }

  // 纯文字（§摘要）：任一章节名互相包含，且 name 够长
  if (chunk.name.length < 2) return false;
  return known.some((k) => k.name.length >= 2 && (k.name.includes(chunk.name) || chunk.name.includes(k.name)));
}

/**
 * 中文数字章号归一："三" → "3"。
 *
 * 【为什么需要这一步】材料的章节名可能是 `第三章 数据`（中文数字），
 * 而模型写 scope 时几乎总是用阿拉伯数字 `§3.2`——两者指的是同一章，
 * 不归一就会把一条完全正确的引用判成"未找到 §3.2"。
 * 这是 S2 收紧旁路后立刻暴露的连带问题：旧实现里 § 无条件合法，所以从没碰到过。
 *
 * 只处理 1–99 的常见写法，超出范围原样返回（宁可判不出，也不猜一个错的值）。
 */
function cnNum(s: string): string {
  if (/^\d+$/.test(s)) return String(Number(s));
  const digit: Record<string, number> = {
    一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
  };
  if (s === '十') return '10';
  const m = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/.exec(s);
  if (m) {
    const tens = m[1] ? digit[m[1]] : 1;
    const ones = m[2] ? digit[m[2]] : 0;
    return String(tens * 10 + ones);
  }
  if (s.length === 1 && digit[s]) return String(digit[s]);
  return s;
}

/** 统一入口：按 kind 分派，返回可直接落库的 locator */
export function attachLocator(
  blocks: Block[],
  input: { kind: LocatorKind; block_idx: number; quote?: string; scope?: string },
): { locator: Locator | null; result: VerifyResult } {
  /**
   * 【越界必须在这里判，不能靠 result.reason 里的文本】
   * 真实踩过：verifyQuote 是**先查长度、后查范围**，
   * 所以「block_idx=99 + quote 只有 6 个字」会先返回「quote 过短」，
   * 越界判定根本没执行到。若这里只看 reason 是否等于「block_idx 越界」，
   * 这条越界 locator 就会被当成正常条目落库 —— blockIdx 存成 99，
   * 前端拿它去 blocks 表取原文只能拿到空，界面上是一条点不开的引用。
   * 所以边界在入口处直接判，与校验函数内部的检查顺序无关。
   */
  if (!Number.isInteger(input.block_idx) || input.block_idx < 0 || input.block_idx >= blocks.length) {
    return {
      locator: null,
      result: { verified: 0, resolvedBlockIdx: input.block_idx, movedBy: 0, reason: 'block_idx 越界' },
    };
  }

  const result = input.kind === 'absence'
    ? verifyAbsence(blocks, input.scope, input.block_idx)
    : verifyQuote(blocks, input.block_idx, input.quote ?? '');

  const target = blocks[result.resolvedBlockIdx] ?? blocks[input.block_idx];
  return {
    locator: {
      blockIdx: result.resolvedBlockIdx,
      page: target?.page ?? null,
      section: target?.section ?? null,
      quote: input.kind === 'absence' ? '' : input.quote ?? '',
      kind: input.kind,
      scope: input.kind === 'absence' ? input.scope : undefined,
    },
    result,
  };
}

/**
 * 报告的 locator 机检：与 attachLocator 的区别是**位置缺失时不丢内容**。
 *
 * 【为什么报告要单独一个入口】
 * 判分时越界的 locator 该丢（拿它取原文只能拿到空，留着毫无价值）。
 * 但报告里模型可能只给一句引文、不给 block_idx（实测发生过，见 schemas.ts 的 ReportLocatorIn）。
 * 那句引文本身仍然是有信息量的——它是"模型在批评材料里的哪一句话"。
 * 直接丢掉，用户就看不到模型究竟指着什么在说，报告的可读性直接砍半。
 *
 * 所以这里对"位置不可解析"的条目做一件事：**保留 quote，位置标空，verified=0**，
 * 并给出 reason 说明为什么没验证。它进入分母（不是"验证通过"），
 * 用户看到的是一条明确标注"位置未标注"的引用，而不是凭空消失的条目。
 */
export function attachReportLocator(
  blocks: Block[],
  input: { kind?: LocatorKind; block_idx: number; quote?: string; scope?: string },
): { locator: Locator | null; verified: 0 | 1 | null; reason: string } {
  const kind: LocatorKind = input.kind === 'absence' ? 'absence' : 'quote';

  // 位置不可解析（-1、负数、越界）→ 保留内容、标未校验
  const inRange = Number.isInteger(input.block_idx) && input.block_idx >= 0 && input.block_idx < blocks.length;
  if (!inRange) {
    const quote = (input.quote ?? '').trim();
    if (kind === 'absence') {
      // absence 没有 quote 可留，只能如实丢弃（没有内容的条目没有价值）
      return { locator: null, verified: null, reason: 'absence 缺少可解析的位置' };
    }
    if (quote.length < MIN_QUOTE) {
      return { locator: null, verified: 0, reason: 'quote 过短且位置缺失' };
    }
    return {
      locator: {
        blockIdx: -1, // 显式 -1：前端据此不显示可点的位置标签
        page: null,
        section: null,
        quote,
        kind: 'quote',
        scope: undefined,
      },
      verified: 0,
      reason: '模型未给出 block_idx（位置未标注，无法逐字核对）',
    };
  }

  const { locator, result } = attachLocator(blocks, {
    kind,
    block_idx: input.block_idx,
    quote: input.quote,
    scope: input.scope,
  });
  if (!locator) return { locator: null, verified: result.verified, reason: result.reason };
  return { locator, verified: result.verified, reason: result.reason };
}

/**
 * 命中率统计 —— 两类 locator 严格分开
 * quote 分母含未命中（不剔除）；absence 单独算"检索范围覆盖率"
 *
 * 【absence 覆盖率的分子只能是 'scope 合法'】
 * 曾经把 'scope 未落在已知章节' 也算进分子 —— 那等于说"scope 非法"也是"查过了"，
 * 于是这个指标恒为 100%，变成一个永远好看的假指标。
 * 覆盖率的意义正是"模型声称查过的范围，有多少真的落在材料里"，
 * 所以不合法的那些必须留在分母、不能留在分子。
 */
export function rateOf(entries: Array<{ kind: LocatorKind; verified: 0 | 1 | null; reason: string }>) {
  const quoteEntries = entries.filter((e) => e.kind === 'quote');
  const absenceEntries = entries.filter((e) => e.kind === 'absence');
  const quoteHit = quoteEntries.filter((e) => e.verified === 1).length;
  const absenceOk = absenceEntries.filter((e) => e.reason === 'scope 合法').length;
  return {
    quote: { total: quoteEntries.length, hit: quoteHit, rate: quoteEntries.length ? quoteHit / quoteEntries.length : 0 },
    absence: { total: absenceEntries.length, ok: absenceOk, rate: absenceEntries.length ? absenceOk / absenceEntries.length : 0 },
  };
}
