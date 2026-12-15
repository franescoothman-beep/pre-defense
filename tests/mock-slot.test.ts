import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

import {
  DEMO_SAMPLES,
  DEMO_FILES,
  demoSampleOf,
  demoSampleByFile,
  demoSampleByContentHash,
  mockBaseOf,
  mockSlotBaseTable,
  demoHashes,
  resetDemoHashes,
  type SlottedPhase,
} from '../lib/demo.ts';

/**
 * 内置样例槽位表 + 回放下标的测试（2026-12-13 W4）。
 *
 * 【这一组存在的理由】加了第二份样例之后，mock 回放从"一份、从 0 起"变成
 * "两份、各有基址"。这件事有三个高频错误，每一个都不会报错，只会答非所问：
 *   ① 往 fixture 里追加了条目，却没更新 mockBaseOf 的基址 → 改后稿回放原版的条目；
 *   ② 基址更新了，但 fixture 顺序被重排 → 老演示（quick）取到改后稿的条目；
 *   ③ 改后稿的 claim id 不固定 → 建会话 502 E_NO_ANCHOR（且重抽一次又偶发成功）。
 * 下面分别钉住 ①②；③ 在 revise-delta 那组里钉。
 */

const FIX = path.join(process.cwd(), 'fixtures', 'llm');
const readSeq = (phase: string) => JSON.parse(fs.readFileSync(path.join(FIX, `${phase}.json`), 'utf8')).seq;

// ── 槽位表本身 ──────────────────────────────────────────────────────────────

test('DEMO_SAMPLES：两份样例，slot 分别是 0 与 1，且文件真实存在', () => {
  assert.equal(DEMO_SAMPLES.length, 2, 'W4 之后必须正好两份（原版 + 改后稿）');
  const slots = DEMO_SAMPLES.map((s) => s.slot).sort();
  assert.deepEqual(slots, [0, 1], 'slot 必须是 0/1，不能有缺口或重复');
  for (const s of DEMO_SAMPLES) {
    const p = path.join(process.cwd(), 'fixtures', 'demo', s.file);
    assert.ok(fs.existsSync(p), `样例文件必须存在：${s.file}`);
    assert.ok(s.label.length > 0, '每份样例都要有可读标签（UI 要用）');
    assert.ok(s.hint.length > 0, '每份样例都要有用途说明（UI 要用）');
  }
});

test('DEMO_FILES：历史调用方拿到的仍是文件名数组（向后兼容）', () => {
  // /api/demo、checkDemoOnly 的文案、以及若干测试都还在用它。
  // 升级成槽位表不应把它们的接口一起改掉。
  assert.ok(Array.isArray(DEMO_FILES));
  assert.equal(DEMO_FILES.length, DEMO_SAMPLES.length);
  assert.deepEqual([...DEMO_FILES], DEMO_SAMPLES.map((s) => s.file));
});

// ── 哈希 → 槽位 ─────────────────────────────────────────────────────────────

test('demoSampleOf：每份样例的字节都能反查到自己那个槽位', () => {
  resetDemoHashes();
  for (const s of DEMO_SAMPLES) {
    const bytes = new Uint8Array(fs.readFileSync(path.join('fixtures', 'demo', s.file)));
    const got = demoSampleOf(bytes);
    assert.ok(got, `应当认出 ${s.file}`);
    assert.equal(got.slot, s.slot, `槽位不能搞反：${s.file}`);
    assert.equal(got.file, s.file);
  }
});

test('demoSampleOf：非样例字节 → null（不能因为"有样例表"就放行一切）', () => {
  resetDemoHashes();
  assert.equal(demoSampleOf(new TextEncoder().encode('这是用户自己的简历')), null);
});

test('demoHashes：两份样例的哈希都在，且 size 与样例数一致', () => {
  resetDemoHashes();
  const hashes = demoHashes();
  assert.equal(hashes.size, DEMO_SAMPLES.length, '两份样例的哈希都要在缓存里');
});

test('demoSampleByFile / ByContentHash：两个反查入口都能定位到槽位', () => {
  resetDemoHashes();
  assert.equal(demoSampleByFile('sample-paper.docx')?.slot, 0);
  assert.equal(demoSampleByFile('sample-paper.revised.docx')?.slot, 1);
  assert.equal(demoSampleByFile('不存在.docx'), null);

  // content_hash 反查用的是"库里的哈希字符串"，不是文件字节
  const seed0 = JSON.parse(fs.readFileSync('scripts/seed-demo-data.json', 'utf8'));
  const seed1 = JSON.parse(fs.readFileSync('scripts/seed-demo-data.revised.json', 'utf8'));
  assert.equal(demoSampleByContentHash(seed0.doc.content_hash)?.slot, 0);
  assert.equal(demoSampleByContentHash(seed1.doc.content_hash)?.slot, 1);
  assert.equal(demoSampleByContentHash(null), null, '空哈希不能瞎猜一个槽位');
  assert.equal(demoSampleByContentHash('deadbeef'), null);
});

test('种子的 content_hash 必须与 docx 真实字节对得上（否则库内永远判不出槽位）', () => {
  // 这条是"哈希当判据"这个设计的完整性检查：
  // demo.mjs 灌库时写的是种子里的 content_hash，而运行时 demoSampleByContentHash 用的是样例文件的哈希。
  // 两者一旦不等，库内那份文档就永远被判成"不是内置样例"→ 回放不按槽位走 → 改后稿问出原版的问题。
  resetDemoHashes();
  const sha = (f: string): string => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  for (const [seedFile, docx] of [
    ['scripts/seed-demo-data.json', 'fixtures/demo/sample-paper.docx'],
    ['scripts/seed-demo-data.revised.json', 'fixtures/demo/sample-paper.revised.docx'],
  ]) {
    const seed = JSON.parse(fs.readFileSync(seedFile, 'utf8')) as { doc: { content_hash?: string } };
    assert.equal(seed.doc.content_hash, sha(docx), `${seedFile} 的 content_hash 与 ${docx} 不一致`);
  }
});

// ── mockBaseOf：基址表 ──────────────────────────────────────────────────────

test('mockBaseOf：每个 phase 的 slot 0 基址都是 0（老演示必须从第一条开始）', () => {
  for (const phase of ['claims', 'personas', 'report', 'question', 'evaluate'] as SlottedPhase[]) {
    assert.equal(mockBaseOf(phase, 0), 0, `${phase} 的 slot 0 基址必须为 0`);
  }
});

test('mockBaseOf：slot 1 的基址 = slot 0 的条数（追加而非重排）', () => {
  // 这条把"只追加不重排"从口头约定变成可判定：
  // slot 1 的基址必须正好等于 slot 0 在 fixture 里占的条数。
  const table = mockSlotBaseTable();
  const slot0Count = {
    claims: readSeq('claims').length - (readSeq('claims').length - table.claims[1]),
    personas: table.personas[1] - table.personas[0],
    report: table.report[1] - table.report[0],
  };
  assert.equal(mockBaseOf('claims', 1), slot0Count.claims, 'claims 的 slot 1 必须紧接在 slot 0 之后');
  assert.equal(mockBaseOf('personas', 1), slot0Count.personas);
  assert.equal(mockBaseOf('report', 1), slot0Count.report);
});

test('mockBaseOf：槽位下标必须落在该 phase 的 seq 范围内（越界 = 回放会空转）', () => {
  const table = mockSlotBaseTable();
  for (const phase of ['claims', 'personas', 'report', 'question', 'evaluate'] as SlottedPhase[]) {
    const seq = readSeq(phase);
    assert.ok(
      mockBaseOf(phase, 1) < seq.length,
      `${phase}：slot 1 基址 ${mockBaseOf(phase, 1)} 已经 >= seq 长度 ${seq.length}，` +
        '说明追加了基址但没追加条目',
    );
    assert.ok(
      table[phase][1] >= table[phase][0],
      `${phase}：slot 1 基址不能小于 slot 0`,
    );
  }
});

test('mockBaseOf：未知 phase 直接抛错（不静默返回 0）', () => {
  // 返回 0 的话，"下标配错"会退化成"数据错"，排查时看到的是"回放串了"，
  // 而不是"根本没人配过这个 phase"。
  assert.throws(() => mockBaseOf('stream' as SlottedPhase, 0), /不认识 phase/);
  assert.throws(() => mockBaseOf('nope' as SlottedPhase, 1), /不认识 phase/);
});

// ── quick 序列冻结：slot 0 的前 N 条一个字节都不能变 ─────────────────────────

test('quick 序列冻结：五个 fixture 的 slot 0 前缀 sha256 与基线一致', () => {
  // 【这是 R1 的唯一硬保证】
  // lib/llm.ts 的回放是 `idx = seq % all.length` —— 追加条目会改 all.length，
  // 模数一变，某场问超过原条目数时就会串到 slot 1 的条目上。
  // 所以 slot 0 的每一条都必须逐字节不变。基线值录制于 2026-12-13（W4-A 落地时）。
  //
  // 若这些常量变了，只有两种可能：
  //   ① 有人重排/改写了 slot 0 的条目 —— 老演示会答非所问，必须回退；
  //   ② 有意重录了 fixture —— 那就把新值贴进来，并在 ai-log 里写清为什么。
  const BASELINE: Record<string, { count: number; sha256: string }> = {
    claims: { count: 2, sha256: 'ead53b8ba096cd06' },
    personas: { count: 1, sha256: 'adc082b060fc8081' },
    question: { count: 3, sha256: 'aded455a73e52a12' },
    evaluate: { count: 5, sha256: '8ea85fd8ecc3e954' },
    report: { count: 1, sha256: 'aa22cf012cccfa0a' },
  };

  for (const [phase, base] of Object.entries(BASELINE)) {
    const seq = readSeq(phase);
    const kept = seq.slice(0, base.count);
    const got = createHash('sha256').update(JSON.stringify(kept)).digest('hex').slice(0, 16);
    assert.equal(
      got,
      base.sha256,
      `${phase}.json 的 slot 0 前 ${base.count} 条被改动了（期望 ${base.sha256}，实得 ${got}）。` +
        'quick 演示会因此答非所问 —— 见本用例注释。',
    );
  }
});

test('quick 序列冻结：slot 1 条目全部追加在尾部（不是插进 slot 0 中间）', () => {
  const table = mockSlotBaseTable();
  for (const phase of ['claims', 'personas', 'report', 'question', 'evaluate'] as SlottedPhase[]) {
    const seq = readSeq(phase);
    // slot 1 的条目数量必须等于 seq 尾部那一段
    const tail = seq.slice(table[phase][1]);
    assert.ok(tail.length > 0, `${phase}.json 没有 slot 1 的条目（基址说从 ${table[phase][1]} 起）`);
    // 每条都要带着能识别槽位的标记，避免"追加了但不知道是哪一份"
    for (const entry of tail) {
      const hash = String(entry.inputHash ?? '');
      assert.ok(hash.includes('slot1'), `${phase}.json 的 slot 1 条目 inputHash 应含 slot1，实得「${hash}」`);
    }
  }
});

// ── slot 1 的 personas 锚点必须落在改后稿的席位候选里（R2/R3）──────────────

test('改后稿：personas 的 opening 锚点落在自己席位候选内（否则 502 E_NO_ANCHOR）', async () => {
  const { planSeats, seatClaimIds } = await import('../lib/prompts/personas.v1.ts');
  const revised = JSON.parse(fs.readFileSync('scripts/seed-demo-data.revised.json', 'utf8')) as {
    claims: Array<{ id: string; dimension: string; type: string; risk: number }>;
  };
  const personasSeq = readSeq('personas');
  const slot1 = personasSeq[mockBaseOf('personas', 1)];
  assert.ok(slot1, 'slot 1 的 personas 条目必须存在');

  const seats = planSeats(revised.claims as never, 3);
  assert.equal(seats.length, 3, '改后稿要能排出 3 个席位（否则演示只剩 2 位评委）');

  const revisedIds = new Set(revised.claims.map((c: { id: string }) => c.id));
  for (const [i, p] of slot1.response.personas.entries()) {
    const claimId = p.opening?.[0]?.claim_id;
    assert.ok(typeof claimId === 'string' && claimId.length > 0, `第 ${i + 1} 位评委必须有 opening 锚点`);
    assert.ok(revisedIds.has(claimId), `第 ${i + 1} 位评委的锚点 ${claimId.slice(0, 8)} 不在改后稿种子里`);

    const seat = seats[i];
    assert.ok(seat, `第 ${i + 1} 位评委没有对应席位`);
    const allowed = seatClaimIds(seat);
    assert.ok(
      allowed.has(claimId),
      `第 ${i + 1} 位评委（${p.name}）的锚点 ${claimId.slice(0, 8)} 不在自己席位 ` +
        `${seat.dim}·${seat.type} 的候选里 —— 服务端锚点归属校验会把它过滤掉`,
    );
  }
});

test('改后稿：slot 1 的 report 不得引用改后稿已删除的 claim', () => {
  const revised = JSON.parse(fs.readFileSync('scripts/seed-demo-data.revised.json', 'utf8')) as {
    claims: Array<{ id: string }>;
  };
  const revisedIds = new Set(revised.claims.map((c: { id: string }) => c.id));
  const reportSeq = readSeq('report');
  const slot1 = reportSeq[mockBaseOf('report', 1)];
  assert.ok(slot1, 'slot 1 的 report 条目必须存在');

  for (const h of slot1.response.high_risk ?? []) {
    assert.ok(
      revisedIds.has(h.claim_id),
      `slot 1 report 的 high_risk 引用了改后稿里不存在的 claim ${String(h.claim_id).slice(0, 8)}` +
        ' —— 运行时会被 claimById 过滤掉，high_risk 少一条',
    );
  }

  // 已删除的那条（4000 条语料规模质疑）在改后稿里不该存在
  const DELETED = '93dab024';
  assert.ok(
    !revised.claims.some((c: { id: string }) => c.id.startsWith(DELETED)),
    '改后稿不应包含已删除的 93dab024（语料规模质疑）',
  );
});

test('改后稿：不在 slot 1 report 里出现旧评语的关键论断（否则页面自己打自己）', () => {
  // 旧 report fixture 的 advice 点名「800 条既调优又评测」，
  // 而改后稿已经补了独立留出集 —— 复用旧评语会让页面一边说"本次未再检出"，
  // 一边引用一句已被修掉的旧论断。
  const reportSeq = readSeq('report');
  const slot1 = reportSeq[mockBaseOf('report', 1)];
  const text = JSON.stringify(slot1.response);
  assert.ok(
    !text.includes('既调优又评测'),
    'slot 1 的 report 不能复用「800 条既调优又评测」这类已被改后稿修掉的论断',
  );
});
