// app/api/demo/route.ts —— 演示模式用：给前端"一键进入内置样例"的入口
//
// 【为什么需要这个接口】
// 演示模式下 upload 走的是"白名单校验"而不是"禁用"，用户仍然需要一条明确的下一步。
// 否则演示模式下的界面就是"什么都点不了"，比允许上传更糟。
//
// 它返回的是"已经解析好、且已抽过质疑点"的内置样例文档。
// 为什么挑"已抽过 claims 的"：只解析过是不够的，没有 claims 就进不了会话
// （POST /api/sessions 会报 E_NO_CLAIMS），用户会撞上第二个失败点。
//
// 【2026-12-13 W4：从"一份"扩到"按槽位两份"】
// 改稿重审（mode=revise）要用改后稿，所以这里必须能按 slot 取。
//   - 不带 slot：返回原版（slot 0）作为默认，并附上 samples 清单供前端列两条入口；
//   - 带 slot=1：返回改后稿。
// 「一次返回清单 + 每份都带 docId」是有意的：前端要能同时显示两条入口，
// 而不是先取原版、再取一次改后稿（那会变成两次串行请求，慢且容易只成功一半）。
//
// 【安全性】只返回内置样例（按 DEMO_SAMPLES 的文件名筛），
// 不返回用户自己上传的材料 —— 否则演示模式仍可能把用户带到他自己的材料上。

import { q } from '@/lib/db';
import { isMockMode, DEMO_SAMPLES, type DemoSample } from '@/lib/demo';

export const dynamic = 'force-dynamic';

type DemoRow = {
  docId: string;
  name: string;
  pages: number | null;
  chars: number;
  mode: string;
  density: string;
  claims: number;
};

type DemoEntry = DemoRow & {
  slot: 0 | 1;
  label: string;
  hint: string;
};

/**
 * 取某个槽位的库内文档。
 *
 * 排序键是「claims 数降序 → 创建时间降序」：同一份文件被反复上传会生成多个 docId，
 * 要挑"有 claims 且最多"的那条，而不是最新那条 ——
 * 按"最新"挑会选到 claims=0 的那份，用户点进去发现没有质疑点，还得重新抽一次。
 */
function rowOf(sample: DemoSample): DemoRow | null {
  const rows = q.all(
    `select d.id, d.name, d.pages, d.chars, d.mode, d.density,
       (select count(*) from claims c where c.doc_id = d.id) as claims
     from documents d
     where d.name = ?
     order by (select count(*) from claims c where c.doc_id = d.id) desc, d.created_at desc
     limit 5`,
    sample.file,
  );
  const withClaims = rows.find((r) => Number(r.claims) > 0);
  if (!withClaims) return null;
  return {
    docId: String(withClaims.id),
    name: String(withClaims.name),
    pages: withClaims.pages === null ? null : Number(withClaims.pages),
    chars: Number(withClaims.chars),
    mode: String(withClaims.mode),
    density: String(withClaims.density),
    claims: Number(withClaims.claims),
  };
}

export async function GET(req: Request) {
  if (!isMockMode()) {
    return Response.json(
      { ok: false, code: 'E_NOT_MOCK', message: '这个接口只在演示模式下使用。' },
      { status: 404 },
    );
  }

  const wanted = new URL(req.url).searchParams.get('slot');
  const sample = wanted === null ? DEMO_SAMPLES[0] : DEMO_SAMPLES.find((s) => String(s.slot) === wanted);
  if (!sample) {
    return Response.json(
      { ok: false, code: 'E_BAD_SLOT', message: `没有 slot=${wanted} 这个内置样例。` },
      { status: 400 },
    );
  }

  // 清单：每份样例是否已在库里、docId、claims 数。缺失的那份只标 missing，不算整体失败。
  const samples: Array<DemoEntry | { slot: 0 | 1; label: string; hint: string; missing: true; file: string }> = [];
  for (const s of DEMO_SAMPLES) {
    const row = rowOf(s);
    if (row) samples.push({ ...row, slot: s.slot, label: s.label, hint: s.hint });
    else samples.push({ slot: s.slot, label: s.label, hint: s.hint, missing: true, file: s.file });
  }

  const picked = rowOf(sample);
  if (!picked) {
    // 文案必须说清"两份都要 npm run demo 灌库"，否则用户只补一份又撞第二个失败点
    const files = DEMO_SAMPLES.map((s) => `${s.file}（${s.label}）`).join(' / ');
    return Response.json(
      {
        ok: false,
        code: 'E_NO_DEMO_DOC',
        message:
          `演示库中还没有可用的内置样例「${sample.file}」（${sample.label}）。` +
          `内置样例需要由 npm run demo 自动灌库：${files}。` +
          '若只灌到一份，通常是种子文件缺失（改后稿需先跑 make-revised-sample.py 与 make-revised-seed.mjs）。',
        samples,
      },
      { status: 409 },
    );
  }

  return Response.json({
    ok: true,
    ...picked,
    slot: sample.slot,
    label: sample.label,
    hint: sample.hint,
    // 前端列"两条入口"用；缺失的条目会被前端标灰而不是消失
    samples,
  });
}
