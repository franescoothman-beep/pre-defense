// lib/seed-sync.ts —— 把「内置样例」的 claim 维度/类型对齐回种子（演示模式专用）
//
// 【这个文件要解决的那一类事故】
// 2026-11-15 录制前实测：用户在质疑点页点了一次「重新抽取」，再开质询，
// 界面上只剩 1 位评委、总共只有 1 问（座位 1/1、第 1/1 问）。
// 根因不是模型抽坏了，而是**席位顺序被分布漂移改了**：
//   planSeats（lib/prompts/personas.v1.ts）按 (dimension,type) 计数排席位、维度按 claim 数降序。
//   种子是 evidence 7 / depth 6 / logic 4 → 席位 [evidence·method, depth·engineering, logic·value]
//   = 陈评委 / 许教授 / 周评委，正好是 fixtures/llm/personas.json 的录制序。
//   而 mock 重抽回放的是 fixtures/llm/claims.json，它把 2 条 claim 判成了 logic/method，
//   于是库内变成 evidence 7 / logic 6 / depth 4 → 席位 [evidence·method, logic·value, depth·engineering]。
//   app/api/sessions/route.ts 是「第 i 位评委 ↔ 第 i 席」按**下标**对齐的，
//   许/周的 opening claim_id 一旦落不进自己的席位候选，就被 filter 掉 → validated 只剩 1 位。
//
// 【为什么修「维度对齐」而不是改「对齐方式」】
// 只把对齐改成按内容匹配，能让 3 位评委都留下来，但**上场顺序会变成 陈/周/许**，
// 而问题文本是 fixtures/llm/question.json 按序号回放的（q1→q2→q3，C15 序号驱动），
// 两者一错位就变成「周评委在问兜底、许教授在问推广」，画面照样是错的。
// 所以必须让席位序**回到录制时那一版**，也就是让库内分布回到种子。
//
// 【2026-12-13 W4：从「一份种子」扩到「按槽位各一份」】
// 加了改后稿之后，同一个函数既要能对齐原版、也要能对齐改后稿。
// 判据仍然是内容指纹（content_hash），只是现在要能回答「这份 doc 属于哪个槽位」。
// 槽位判定统一走 lib/demo.ts 的 demoSampleByContentHash()，不在这里另写一套。
//
// 【只 UPDATE 两列、不删不插】
// block_idx / quote / risk / verified 是锚点与机检结果，动了溯源就废；
// 只改 dimension/type 这两个「可再判」的标签，且仅对内置样例生效。

import fs from 'node:fs';
import path from 'node:path';
import { q, tx } from './db';
import type { DemoSample } from './demo';
import { DEMO_SAMPLES, demoSampleByFile } from './demo';

/** 种子文件：槽位 → 路径（相对仓库根；与 scripts/demo.mjs 用的是同一份） */
export const SEED_PATHS: Record<0 | 1, string> = {
  0: path.join(process.cwd(), 'scripts', 'seed-demo-data.json'),
  1: path.join(process.cwd(), 'scripts', 'seed-demo-data.revised.json'),
};

/** 兼容旧引用：原版种子的路径 */
export const SEED_PATH = SEED_PATHS[0];

export type DemoSeed = {
  doc: {
    id: string;
    name: string;
    content_hash?: string | null;
    [k: string]: unknown;
  };
  blocks: Array<{ idx: number; text: string; [k: string]: unknown }>;
  claims: Array<{
    id: string;
    dimension: string;
    type: string;
    [k: string]: unknown;
  }>;
};

const cachedSeeds = new Map<0 | 1, DemoSeed | null>();

/**
 * 读某个槽位的种子（惰性 + 进程内缓存）。
 *
 * 缓存是安全的：种子是仓库资产，运行期不会变。
 * 读不到时返回 null（演示模式以外、或没把种子带上的部署），调用方一律当「不适用」处理。
 */
export function demoSeed(slot: 0 | 1 = 0): DemoSeed | null {
  if (cachedSeeds.has(slot)) return cachedSeeds.get(slot) ?? null;
  const p = SEED_PATHS[slot];
  try {
    const seed = JSON.parse(fs.readFileSync(p, 'utf8')) as DemoSeed;
    cachedSeeds.set(slot, seed);
    return seed;
  } catch {
    console.warn(`[seed-sync] 未找到种子文件：${p}（槽位 ${slot}，跳过维度对齐）`);
    cachedSeeds.set(slot, null);
    return null;
  }
}

/** 全部可用的槽位（某份种子缺失时自动跳过） */
export function availableSlots(): Array<0 | 1> {
  return ([0, 1] as const).filter((s) => demoSeed(s) !== null);
}

/** 测试用：清缓存 */
export function resetDemoSeedCache(): void {
  cachedSeeds.clear();
}

/**
 * 这份 doc 属于哪个槽位。
 *
 * 判据用**内容指纹**（与 lib/demo.ts 同一思路）：docId 每次上传都会变，
 * 只有文件字节的哈希是稳定的。也接受 docId 直接等于种子里记录的 id
 * （demo.mjs 灌种时用的就是它）。
 *
 * 返回 null 表示**不是内置样例**——真实模式上传自己的材料一律走到这里，
 * 调用方必须当「不适用」处理，不许顺手对齐。
 */
export function demoSlotOfDoc(docId: string): DemoSample | null {
  const row = q.get('select id, name, content_hash from documents where id = ?', docId);
  if (!row) return null;

  // ① docId 直接命中某份种子的 doc.id（灌库时的路径）
  for (const slot of availableSlots()) {
    const seed = demoSeed(slot);
    if (seed && String(row.id) === seed.doc.id) {
      const byFile = demoSampleByFile(seed.doc.name);
      if (byFile) return byFile;
    }
  }

  // ② 按内容哈希反查（用户在前端重传同一份样例时的路径）
  const hash = row.content_hash === null || row.content_hash === undefined ? null : String(row.content_hash);
  if (!hash) return null;
  for (const slot of availableSlots()) {
    const seed = demoSeed(slot);
    if (seed && seed.doc.content_hash && String(seed.doc.content_hash) === hash) {
      const byFile = demoSampleByFile(seed.doc.name);
      if (byFile) return byFile;
    }
  }
  return null;
}

/** 这份材料是不是内置样例（任一槽位） */
export function isDemoDoc(docId: string): boolean {
  return demoSlotOfDoc(docId) !== null;
}

export type DimDrift = { id: string; dimension: string; type: string };

/** 算出库内与某个槽位种子的 (dimension,type) 漂移项（不写库，便于诊断脚本复用） */
export function diffDemoClaimDims(docId: string, slot?: 0 | 1): DimDrift[] {
  const resolved = slot ?? demoSlotOfDoc(docId)?.slot ?? null;
  if (resolved === null) return [];
  const seed = demoSeed(resolved);
  if (!seed) return [];

  const liveRows = q.all('select id, dimension, type from claims where doc_id = ?', docId);
  const seedById = new Map(seed.claims.map((c) => [c.id, c]));
  const drift: DimDrift[] = [];
  for (const r of liveRows) {
    const s = seedById.get(String(r.id));
    if (s && (String(r.dimension) !== s.dimension || String(r.type) !== s.type)) {
      drift.push({ id: String(r.id), dimension: s.dimension, type: s.type });
    }
  }
  return drift;
}

/**
 * 把内置样例的 claim 维度/类型按**自己槽位**的种子对齐。
 *
 * @returns 对齐了的条数；0 表示本就一致或不是内置样例；-1 表示执行失败（已回滚）
 */
export function syncDemoClaimDims(docId: string): number {
  const sample = demoSlotOfDoc(docId);
  if (!sample) return 0;

  const drift = diffDemoClaimDims(docId, sample.slot);
  if (drift.length === 0) return 0;

  try {
    tx(() => {
      for (const d of drift) {
        q.run('update claims set dimension = ?, type = ? where id = ?', d.dimension, d.type, d.id);
      }
    });
    return drift.length;
  } catch (e) {
    console.warn('[seed-sync] 对齐 claim dimension/type 失败（已回滚，不影响真实模式）：', e);
    return -1;
  }
}

/** 全部槽位的种子文件名（测试与灌库脚本遍历用） */
export function demoSampleFiles(): string[] {
  return DEMO_SAMPLES.map((s) => s.file);
}
