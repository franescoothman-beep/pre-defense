// lib/demo.ts —— 「MOCK 演示模式只允许内置样例」的判定 + 内置样例槽位表（纯函数，前后端共用）
//
// 【为什么必须有服务端拦截，不能只靠前端置灰】
// 前端置灰是"友好提示"，不是"防护"。绕过前端有无数种办法：
// 直接 curl、禁用 JS、改 JS、复用旧的 fetch。
// 若服务端照单全收，那 mock 模式就会拿用户的**无关文件**去回放内置样例的剧本 ——
// 表现为"凭我这份简历，评委却在问论文里的 800 条评测集"，
// 这正是 §3.9 说的"不静默接手"要禁止的事。
//
// 【为什么判据是内容指纹，不是 docId / 文件名】
// docId 是上传时新生成的 UUID（实测库里已有 8 份字节完全相同的 sample-paper.docx，
// 各自是不同 UUID）。文件名更是可以随便改。
// 只有"文件字节的哈希"是稳定的：同一份内置样例，无论上传多少次、叫什么名字，哈希都一致。
//
// 【为什么会话的 mock 回放依赖这一点】
// mock 是**序号驱动**（C15），不按内容路由。所以只要用户上传的是别的文件，
// 系统仍然会回放内置样例的那套问题 —— 内容对不上，模型看起来像在说胡话。
// 拦住它，才是对用户诚实。
//
// 【2026-12-13 W4：从"一份样例"升级为"带槽位的两份样例"】
// 改稿重审（mode=revise）必须有一份**改后的材料**可回放，否则零 Key 永远进不了 revise。
// 加了第二份样例后，mock 回放就不能再靠"进程内游标碰运气"了：
//   - 每份样例是独立的 docId → 游标各自从 0 起；
//   - 但 fixtures 里两条 seq 是**追加在同一个文件**里的（只追加不重排，见 mock-slot 测试）。
// 所以每个 phase 的下标必须由 `mockBaseOf(phase, slot)` **显式给出**。
// 缺了这一步的典型故障：改后稿的 personas 取到 slot 0 的人设（锚点是原版 claim id），
// 三个 opening 全部落空 → 建会话 502 E_NO_ANCHOR，而且重抽一次又会偶发成功。

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isMockMode as runtimeMockMode } from './mode';

/** 内置样例所在目录（相对仓库根） */
export const DEMO_DIR = path.join('fixtures', 'demo');

/**
 * 内置样例槽位表。
 *
 * slot 的用途只有一个：算出这个 phase 在 fixtures 里该从第几条开始回放。
 * **slot 与"第几份样例"是同一件事**，不要另立第二套编号。
 */
export type DemoSample = {
  /** fixtures/demo 下的文件名 */
  file: string;
  /** 槽位号。0 = 原版（quick 演示用），1 = 改后稿（revise 演示用） */
  slot: 0 | 1;
  /** 给 UI 看的短标签 */
  label: string;
  /** 给 UI 看的一句话用途说明 */
  hint: string;
};

export const DEMO_SAMPLES: readonly DemoSample[] = [
  {
    file: 'sample-paper.docx',
    slot: 0,
    label: '原版样例',
    hint: '一份有真问题的论文，用来走完整的质询 → 报告',
  },
  {
    file: 'sample-paper.revised.docx',
    slot: 1,
    label: '改后样例',
    hint: '同一份材料按报告建议改过一版，用来走「改材料再看一次」',
  },
];

/**
 * 内置样例文件名清单。
 *
 * **保留这个导出**：`/api/demo`、`tests/demo.test.ts`、以及 `checkDemoOnly` 的文案
 * 都还在用它，改成槽位表是内部结构变化，不该逼所有调用方一起改。
 */
export const DEMO_FILES: readonly string[] = DEMO_SAMPLES.map((s) => s.file);

/** 是否处于 MOCK 演示模式（唯一判定出口，运行期可被 /api/mode 覆盖） */
export function isMockMode(): boolean {
  return runtimeMockMode();
}

/** 文件字节的 sha256（十六进制） */
export function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * 内置样例的哈希 → 槽位映射（惰性读取 + 进程内缓存）。
 *
 * 缓存是安全的：内置样例文件是仓库资产，运行期不会变。
 * 若测试里需要构造"样例被换掉"的场景，用 `resetDemoHashes()` 清缓存。
 */
let cachedByHash: Map<string, DemoSample> | null = null;

function loadHashMap(): Map<string, DemoSample> {
  if (cachedByHash) return cachedByHash;
  const out = new Map<string, DemoSample>();
  for (const sample of DEMO_SAMPLES) {
    const p = path.join(process.cwd(), DEMO_DIR, sample.file);
    try {
      out.set(sha256Of(new Uint8Array(fs.readFileSync(p))), sample);
    } catch {
      // 样例文件缺失：不把整个演示模式打死，只是此时"什么都对不上"。
      // 会在调用处被当成"不是内置样例"，从而拒绝上传 —— 这是安全的失败方向。
      console.warn(`[demo] 内置样例缺失：${p}（槽位 ${sample.slot} / ${sample.label}）`);
    }
  }
  cachedByHash = out;
  return out;
}

/**
 * 内置样例的哈希集合。
 *
 * **保留 Set 形态**：历史调用方（含测试）把它当 `Set<string>` 用；
 * 需要槽位的调用方请用 `demoSampleOf()`，不要在这里反查顺序。
 */
export function demoHashes(): Set<string> {
  return new Set(loadHashMap().keys());
}

/** 测试用：清掉哈希缓存 */
export function resetDemoHashes(): void {
  cachedByHash = null;
}

/** 这份字节是不是内置样例之一 */
export function isDemoSample(bytes: Uint8Array): boolean {
  return loadHashMap().has(sha256Of(bytes));
}

/** 这份字节是哪个槽位的内置样例；不是样例 → null */
export function demoSampleOf(bytes: Uint8Array): DemoSample | null {
  return loadHashMap().get(sha256Of(bytes)) ?? null;
}

/** 按文件名找槽位（灌库脚本与种子对齐用）；找不到 → null */
export function demoSampleByFile(file: string): DemoSample | null {
  return DEMO_SAMPLES.find((s) => s.file === file) ?? null;
}

/**
 * 按内容哈希找槽位（docId 反查用：documents.content_hash 是落库时算的同款 sha256）。
 *
 * 拿到的是**库里的哈希**，不是文件字节，所以单独出一个入口，
 * 免得调用方为了判槽位去读一遍样例文件。
 */
export function demoSampleByContentHash(hash: string | null | undefined): DemoSample | null {
  if (!hash) return null;
  return loadHashMap().get(String(hash)) ?? null;
}

// ── 槽位 → 各 phase 在 fixture 里的起始下标 ────────────────────────────────

/** 支持槽位的 phase（只有这三个 fixture 是"按材料"分版本的，见下方说明） */
export type SlottedPhase = 'claims' | 'personas' | 'report';

/**
 * 每个 phase 的槽位起始下标。
 *
 * 为什么不给 `question` / `evaluate` 槽位：
 *   这两个 phase 的 fixture 是**按场次轮次**回放的（q1→q2→q3、答案 1→N），
 *   与"用的是哪份材料"无关 —— revise 档 mainsEach=1/followupsEach=0，
 *   三问的锚点与 quick 完全同指（席位序不变），所以"问什么"不需要分版本。
 *   而"怎么评"必须分版本：旧 report fixture 的评语点名「800 条既调优又评测」，
 *   改后稿已把这条修掉，复用它会让页面自己打自己。
 *
 * 序数组的语义：`[slot0 起始, slot1 起始]`，末尾数字同时是"上一槽位的条数"。
 * 例：claims 的 slot 0 有 2 条（下标 0、1），slot 1 从下标 2 起。
 */
const MOCK_SLOT_BASE: Record<SlottedPhase, readonly [number, number]> = {
  claims: [0, 2],
  personas: [0, 1],
  report: [0, 1],
};

/**
 * 这个 phase、这个槽位的回放起始下标。
 *
 * 非内置样例（真实模式，或演示模式下不该出现的情况）由调用方决定**不要传 replaySeq**，
 * 而不是传一个假的 0 —— 传了就会把游标钉死在下标 0，多轮场景会反复回放第一条。
 */
export function mockBaseOf(phase: SlottedPhase, slot: 0 | 1): number {
  const bases = MOCK_SLOT_BASE[phase];
  if (!bases) {
    // 写死抛错而不是返回 0：未知 phase 静默返回 0 会让"下标配错"变成数据错，
    // 排查时看到的是"回放串了"，而不是"根本没人配过这个 phase"。
    throw new Error(`[demo] mockBaseOf 不认识 phase：${String(phase)}（已知：${Object.keys(MOCK_SLOT_BASE).join(', ')}）`);
  }
  return bases[slot];
}

/** 槽位合计（测试与诊断脚本用） */
export function mockSlotBaseTable(): Record<SlottedPhase, readonly [number, number]> {
  return { ...MOCK_SLOT_BASE };
}

/**
 * 服务端拦截的判定入口。
 *
 * 返回 null 表示放行；返回对象表示拒绝（由路由转成 4xx）。
 *
 * 注意：**只在 mock 模式下拦截**。真实模式必须照常接受任何合法 PDF/DOCX ——
 * 那是产品本体，不能因为"演示模式有约束"就把真实模式一起收紧。
 */
export type DemoGuardResult = { code: 'E_MOCK_NOT_DEMO'; message: string } | null;

export function checkDemoOnly(bytes: Uint8Array, filename: string): DemoGuardResult {
  if (!isMockMode()) return null;
  if (isDemoSample(bytes)) return null;

  const list = DEMO_SAMPLES.map((s) => `${s.file}（${s.label}）`).join(' / ');
  return {
    code: 'E_MOCK_NOT_DEMO',
    message:
      `演示模式仅支持内置样例：${list}。` +
      `你上传的「${filename}」不是内置样例。` +
      `若要看自己的材料，请在页面顶部切到「真实 · 实时模型」模式` +
      `（或把 MOCK_LLM 设为 0 后重启）并配置模型密钥；` +
      `或在演示模式下改用内置样例。`,
  };
}
