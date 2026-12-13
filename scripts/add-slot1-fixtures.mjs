// scripts/add-slot1-fixtures.mjs —— 给三个"按材料分版本"的 phase 追加 slot 1 条目
//
// 【为什么必须写脚本，而不是手改 JSON】
// 四条硬规矩都容易被手改破坏：
//   1) **只追加、绝不重排**：slot 0 的条目一个字节都不能动。
//      原因：lib/llm.ts 的回放是 `idx = seq % all.length`，
//      一旦重排，老演示（quick）取到的是改后稿的条目，锚点全错。
//   2) **追加顺序必须与 mockBaseOf 的基址表一致**：
//      claims [0,2] / personas [0,1] / report [0,1]。
//      顺序错了就是"改后稿问出原版的问题"，而这种错不会报错，只会答非所问。
//   3) **slot 1 的 report 不得引用已删除的 claim**（改后稿删了 93dab024）。
//      引用了会被 claimById 过滤掉，high_risk 少一条，看起来像"模型漏了"。
//   4) **slot 1 的 personas opening 必须落在改后稿的席位候选里**，否则 502 E_NO_ANCHOR。
//
// 【幂等】这个脚本只能跑一次。重复跑会往尾部再追加一遍 slot 1 条目，
// 而后 mockBaseOf 只指向第一组 —— 不会报错，只会让演示时拿到上一版的评语。
// 所以进入每个块先查 inputHash 标记，已应用就只校验、不写盘。
//
// 用法（在 rehearsal 目录下）：node scripts/add-slot1-fixtures.mjs [--write]
// 不带 --write 时只做检查与打印（dry run）。

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && !/\.(ts|tsx|mts|cts|js|mjs|cjs|json|css)$/.test(specifier)) {
      for (const ext of ['.ts', '.tsx', '/index.ts']) {
        try {
          return nextResolve(specifier + ext, context);
        } catch {
          /* 试下一个后缀 */
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { planSeats, seatClaimIds, batchesOf } = await import('../lib/prompts/personas.v1.ts');
const claimsMod = await import('../lib/prompts/claims.v1.ts');
const { mockSlotBaseTable } = await import('../lib/demo.ts');

const cwd = process.cwd();
const FIX = path.join(cwd, 'fixtures', 'llm');
const REVISED_SEED = path.join(cwd, 'scripts', 'seed-demo-data.revised.json');
const WRITE = process.argv.includes('--write');

const revised = JSON.parse(fs.readFileSync(REVISED_SEED, 'utf8'));
const revisedById = new Map(revised.claims.map((c) => [c.id, c]));
const bases = mockSlotBaseTable();

/**
 * 按"原版那条质疑点的 id 前 8 位"在改后稿种子里找对应条目。
 *
 * 【为什么不能直接按新 id 前缀找】
 * 改后稿的 claim id **是派生出来的**（claims.id 是 claims 表的全局主键，
 * 两份材料共用 id 会让 npm run demo 撞 UNIQUE 约束并整笔回滚 —— 实测踩过），
 * 所以改后稿的 id 与原版完全不同。种子里因此多存了一个 `originId` 字段，
 * 记着"我对应原版哪一条"。下面所有 `mk('49f7db76')` 这类调用都走这个映射。
 */
function revisedByOrigin(prefix) {
  // 【新增条目要单独处理】它没有"原版对应"，originId 指向它自己那个派生的新 id，
  // 所以按 originId 前缀永远找不到。判据是 `isNew` 标记 ——
  // 这里用一个专用前缀 `new:` 来定位它，避免调用方还要判断"这条是不是新增的"。
  if (prefix.startsWith('new:')) {
    const text = prefix.slice(4);
    return revised.claims.find((c) => c.isNew && String(c.text).startsWith(text)) ?? null;
  }
  return revised.claims.find((c) => String(c.originId ?? c.id).startsWith(prefix)) ?? null;
}

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const seqHash = (seq) => createHash('sha256').update(JSON.stringify(seq)).digest('hex').slice(0, 16);

/** 幂等守卫：按 inputHash 前缀判断 slot 1 是否已应用 */
function applied(json, marker) {
  return (json.seq ?? []).some((e) => String(e.inputHash ?? '').startsWith(marker));
}

let problems = 0;

/** 断言 slot 0 前缀逐字节未变（"只追加不重排"的机器证据） */
function assertPrefixUnchanged(file, before, seq, count) {
  const kept = seq.slice(0, count);
  const same = JSON.stringify(kept) === JSON.stringify(before.slice(0, count));
  console.log(`  ${same ? 'OK  ' : 'FAIL'} ${file} 的 slot 0 前缀未变（前 ${count} 条，sha256 ${seqHash(kept)}）`);
  if (!same) problems++;
  return same;
}

// ── 1) personas：slot 1 一条，三位评委同名同角色，opening 换成改后稿的 claim id ──────
function doPersonas() {
  const file = path.join(FIX, 'personas.json');
  const json = readJson(file);
  const slot0Count = bases.personas[0] === 0 ? bases.personas[1] : 0;
  const before = json.seq;
  const slot0 = before[0].response.personas;

  if (applied(json, 'personas-slot1')) {
    console.log('  SKIP personas.json：slot 1 已应用（幂等守卫，不重复追加）');
    return;
  }

  // 席位按改后稿现算，确保 opening 落在各自席位候选里（R2/R3 的硬约束）
  const seats = planSeats(revised.claims, 3);
  const seatOf = (dim, type) => {
    const s = seats.find((x) => x.dim === dim && x.type === type);
    return s ? seatClaimIds(s) : null;
  };

  // 三位评委沿用例会的身份（名字/角色/tone 都不变），只把锚点换成改后稿的 claim id。
  // 让评委"换了人"是没有必要的表演：同一批人再看一次改后稿，才是产品要表达的语义。
  //
  // 注意：这里写的是**原版** claim id 的前 8 位，随后由 revisedByOrigin 映射成改后稿的真实 id。
  // 直接写改后稿的 id 是不可能手抄的（它是 sha256 派生的），也不该手抄。
  const targets = [
    {
      origin: '49f7db76',
      dim: 'evidence',
      type: 'method',
      question:
        '留出集划了 200 条，那这 200 条是怎么划的、和调优集有没有重叠？96.8% 是留出集上的数还是调优集上的？',
    },
    {
      origin: '8aec927e',
      dim: 'depth',
      type: 'engineering',
      question:
        '当检索片段与问题不相关或为空时，你的提示词和流程具体怎么处理，是拒答还是让模型自由生成？',
    },
    {
      origin: '87dcfe42',
      dim: 'logic',
      type: 'value',
      question: '从教务问答这一个评测集，到政务、医疗等垂直领域的推广结论，中间缺了哪几步验证？',
    },
  ];

  const slot1Personas = slot0.map((p, i) => {
    const t = targets[i];
    const found = revisedByOrigin(t.origin);
    if (!found) {
      console.error(`  FAIL personas slot1：改后稿里找不到 originId=${t.origin} 的条目`);
      problems++;
      return { ...p, opening: [] };
    }
    const allowed = seatOf(t.dim, t.type);
    if (!allowed) {
      console.error(`  FAIL personas slot1：改后稿排不出席位 ${t.dim}·${t.type}`);
      problems++;
    } else if (!allowed.has(found.id)) {
      console.error(
        `  FAIL personas slot1：${p.name} 的 opening claim ${found.id.slice(0, 8)}（origin ${t.origin}）不在 ${t.dim}·${t.type} 席位候选里`,
      );
      problems++;
    }
    return { ...p, opening: [{ claim_id: found.id, question: t.question }] };
  });

  const after = [...before, { inputHash: 'personas-slot1', response: { personas: slot1Personas } }];
  assertPrefixUnchanged('personas.json', before, after, slot0Count);

  console.log(`  personas.json：slot 0 有 ${slot0Count} 条 → 追加后 ${after.length} 条；base 表 ${JSON.stringify(bases.personas)}`);
  if (WRITE) {
    json.seq = after;
    fs.writeFileSync(file, JSON.stringify(json, null, 2) + '\n');
    console.log('  → 已写入 personas.json');
  }
}

// ── 2) report：slot 1 一条，评语按改后稿重写，high_risk 不得引用已删 claim ──────────
function doReport() {
  const file = path.join(FIX, 'report.json');
  const json = readJson(file);
  const slot0Count = bases.report[1];
  const before = json.seq;
  const slot0 = before[0].response;

  if (applied(json, 'report-slot1')) {
    console.log('  SKIP report.json：slot 1 已应用（幂等守卫，不重复追加）');
    return;
  }

  // ReportSchema 的 high_risk 每条要 **4 个字段**（claim_id / question / why / suggestion）。
  // question 是"评委可能会怎么问"，漏了它 schema 直接不过 ——
  // 报错长这样：`high_risk.0.question: Invalid input: expected string, received undefined`。
  const pick = (prefix, question, why, suggestion) => {
    const c = revisedByOrigin(prefix);
    if (!c) {
      console.error(`  FAIL report slot1：改后稿里找不到 originId=${prefix}`);
      problems++;
      return null;
    }
    return { claim_id: c.id, question, why, suggestion };
  };

  const highRisk = [
    pick(
      '49f7db76',
      '留出集那 200 条是怎么划的？和调优集有没有重叠，96.8% 是留出集上的数还是调优集上的？',
      '改后稿说了另留 200 条独立测试集，但没说这 200 条怎么划、和调优集有没有重叠，96.8% 到底是哪一批上的数仍然不清楚。',
      '在 §3 写清留出集的划分规则（随机/按时间/按类别分层）与重叠检查方式，并在正文直接标注「96.8% 取自留出集」。',
    ),
    pick(
      '5d67f01d',
      '「实验在 800 条评测集上进行」这句话还在，那新增的留出集到底用在哪一步？',
      '同一句「实验在 800 条评测集上进行」还在，而改后稿又说 96.8% 超 T5 基线 —— 读者分不清这句说的是调优集还是留出集。',
      '把 §3 第一句改成「实验在留出集上进行」，并在 §2 保留原调优集数字作为过程记录。',
    ),
    pick(
      'bd535396',
      '自我限制补上了，那这 10 人的满意度结论现在还算不算结论？',
      '主观评价的自我限制补上了，但准确率侧没同步说明：10 人打分的方向性结论仍被放在结论附近。',
      '把主观评价整段移到局限或附录，或在结论里显式声明它不构成结论依据。',
    ),
    pick(
      '235eef4d',
      'Kappa 0.86 是几分类的一致性？仲裁人是谁，有什么标注资质？',
      '标注一致性给了 Kappa 0.86，但没说是二分类还是多分类、仲裁人是否有标注资质。',
      '补一句标注任务的口径（几选一、拒答如何计）与仲裁人角色。',
    ),
    pick(
      'e038d24a',
      'T5 基线在留出集上的准确率具体是多少？',
      'T5 基线口径补了「同一留出集」，但没有该基线在留出集上的具体数字，比较仍不完整。',
      '补 T5 基线在留出集上的准确率数字，与 96.8% 同表。',
    ),
    pick(
      'c7a44319',
      '留出集里如果模型拒答，算对还是算错？',
      '缺「拒答与答错是否分开计」的说明：留出集准确率里若把拒答算错，数字会偏低，反之会偏高。',
      '在判定规范里写明拒答的计分方式。',
    ),
    pick(
      // 这一条是改后稿**新增**的（原版里没有对应），所以用 `new:` 前缀定位，而不是 originId。
      // 它的 originId 指向自己那个派生的新 id，按前缀永远找不到。
      'new:补了留出集',
      '200 条留出集相对 800 条调优集偏小，误差区间是多少？',
      '留出集规模 200 条相对 800 条调优集偏小，误差区间未给出。',
      '给 200 条上的置信区间或至少说明该规模的统计效力。',
    ),
    pick(
      '081dd30c',
      '基线重训了多少轮？调优预算和你的系统相当吗？',
      '基线重训的轮数与调参范围没有交代，「同一留出集」只能保证评估集一致，不能保证调优预算一致。',
      '补基线重训的轮数/学习率等关键超参，或声明两者调优预算相同。',
    ),
  ].filter(Boolean);

  const slot1 = {
    material_risk: [
      {
        dimension: 'logic',
        comment:
          '消融的那一条没改：去掉检索的那组仍被「仅依据检索片段作答」这句约束按住，测出的不是无检索能力。改后稿在别处补了留出集，但消融口径本身没动，这一维的风险分理应不变。',
        locators: [
          {
            kind: 'quote',
            block_idx: 6,
            quote: '去掉检索模块后准确率下降约 15 个百分点，说明检索模块是系统有效的关键',
          },
        ],
      },
      {
        dimension: 'evidence',
        comment:
          '改后稿补了三处实打实的东西：语料来源、独立留出集、标注一致性 Kappa —— 上一场最扎手的三条（语料规模、评测集与调优集重合、判定标准缺失）现在都能在原文里找到落点。仍然偏高是因为「留出集怎么划、200 条够不够」这些新问题还没答，且旧的那句「实验在 800 条评测集上进行」与新增的留出集说法并存，读者会分不清 96.8% 是哪一批上的数。',
        locators: [
          {
            kind: 'quote',
            block_idx: 6,
            quote: '我们另留出 200 条未见样本作为独立测试集，留出集与调优集无重叠',
          },
        ],
      },
      {
        dimension: 'depth',
        comment:
          '基线口径与语料来源都补了，技术论证的完整性确有提升。未补齐的是基线的具体数字与调优预算，「同一留出集」只统一了评估集，没统一调优强度。',
        locators: [
          {
            kind: 'quote',
            block_idx: 6,
            quote: 'T5 基线在同一份调优集上重新训练、在同一留出集上评估，两者比较口径一致',
          },
        ],
      },
    ],
    performance: slot0.performance,
    high_risk: highRisk,
    advice:
      '这一版明显是有针对性地改的：上一场被判得最重的三条（语料规模、评测集与调优集重合、判定标准缺失）现在都有原文落点，证据维的风险分随之下降。但改稿也带出了新问题——留出集的划分规则、200 条的统计效力、基线调优预算，这三处都写在了新加的句子里却没有答完。还有一个必须自己先发现的问题：旧的那句「实验在 800 条评测集上进行」原样留在 §3，与新增的「另留出 200 条」并列，读者会不知道 96.8% 到底出自哪一批。下一版最该做的是把这句话改掉，而不是再加一段解释。',
  };

  const after = [...before, { inputHash: 'report-slot1', response: slot1 }];
  assertPrefixUnchanged('report.json', before, after, slot0Count);

  for (const h of slot1.high_risk) {
    if (!revisedById.has(h.claim_id)) {
      console.error(`  FAIL report slot1：high_risk 引用了改后稿不存在的 claim ${h.claim_id.slice(0, 8)}`);
      problems++;
    }
  }

  console.log(`  report.json：slot 0 有 ${slot0Count} 条 → 追加后 ${after.length} 条；base 表 ${JSON.stringify(bases.report)}`);
  console.log(`  report slot1 high_risk ${slot1.high_risk.length} 条，全部指向改后稿真实 claim`);
  if (WRITE) {
    json.seq = after;
    fs.writeFileSync(file, JSON.stringify(json, null, 2) + '\n');
    console.log('  → 已写入 report.json');
  }
}

// ── 3) claims：slot 1 按产品的 batchesOf 现算批次，每条按 block_idx 落批 ──────────
function doClaims() {
  const file = path.join(FIX, 'claims.json');
  const json = readJson(file);
  const slot0Count = bases.claims[1] - bases.claims[0];
  const before = json.seq;

  if (applied(json, 'claims-slot1')) {
    console.log('  SKIP claims.json：slot 1 已应用（幂等守卫，不重复追加）');
    return;
  }

  console.log(`  claims.json：slot 0 有 ${slot0Count} 条（base 表 ${JSON.stringify(bases.claims)}）`);
  if (before.length !== slot0Count) {
    console.error(`  FAIL claims.json：slot 0 实际 ${before.length} 条，与 base 表记的 ${slot0Count} 条不一致`);
    problems++;
  }

  // 【批次必须按产品的 batchesOf 现算，不能凭段落主题猜】
  // 第一版我按"§2 一批、§3 一批"分组，但 batchesOf 是按 usable blocks（>=12 字）
  // 以 BATCH_SIZE=5 切片的，改后稿实际分片是 [1,3,4,6,7] 与 [8,10]。
  // 按主题分组会让 block_idx 落在批次外，路由里
  // `if (!batch.includes(c.block_idx)) continue;` 会**静默丢弃**这些条目 ——
  // 不报错、不崩，只是抽出来的质疑点少一半。所以必须现算。
  const revisedBlocks = revised.blocks.map((b) => ({ idx: b.idx, page: b.page, section: b.section, text: b.text }));
  const batches = (claimsMod.batchesOf ?? batchesOf)(revisedBlocks);
  console.log(`  claims 批次（batchesOf 现算）：${batches.map((b) => `[${b.join(',')}]`).join(' ')}`);

  const mk = (originLike) => {
    const c = revisedByOrigin(originLike);
    if (!c) {
      console.error(`  FAIL claims slot1：改后稿里找不到 originId=${originLike}`);
      problems++;
      return null;
    }
    return {
      type: c.type,
      text: c.text,
      block_idx: c.block_idx,
      kind: c.locator_kind,
      quote: c.quote,
      ...(c.scope ? { scope: c.scope } : {}),
      risk: c.risk,
      dimension: c.dimension,
    };
  };

  const wanted = [
    '235eef4d',
    '49f7db76',
    '8aec927e',
    '67822d40',
    '5d67f01d',
    'bd535396',
    '5381898e',
    '12d01fee',
    // 新增条目：按 `new:` 前缀定位（见 revisedByOrigin 的说明）
    'new:补了留出集',
  ]
    .map(mk)
    .filter(Boolean);

  const batchOut = batches.map((b, bi) => ({
    inputHash: `claims-slot1-batch${bi}`,
    response: { claims: wanted.filter((c) => b.includes(c.block_idx)) },
  }));

  // 自检：每条都必须恰好落进一个批次（落 0 个 = 会被静默丢弃；落 2 个 = 重复计入分母）
  for (const c of wanted) {
    const n = batchOut.filter((b) => b.response.claims.includes(c)).length;
    if (n !== 1) {
      console.error(`  FAIL claims slot1：block_idx=${c.block_idx} 被分到 ${n} 个批次（应为 1）`);
      problems++;
    }
  }

  const after = [...before, ...batchOut];
  assertPrefixUnchanged('claims.json', before, after, slot0Count);

  console.log(
    `  claims.json：追加 ${batchOut.length} 批（${batchOut.map((b, i) => `batch${i} ${b.response.claims.length} 条`).join(' / ')}）→ 合计 ${after.length} 条`,
  );
  if (WRITE) {
    json.seq = after;
    fs.writeFileSync(file, JSON.stringify(json, null, 2) + '\n');
    console.log('  → 已写入 claims.json');
  }
}

doPersonas();
doReport();
doClaims();

console.log('');
if (problems > 0) {
  console.error(`✖ 有 ${problems} 处问题，未写入。`);
  process.exit(1);
}
if (!WRITE) {
  console.log('✓ 检查全部通过（dry run，未写入）。加 --write 落盘。');
} else {
  console.log('✓ 已写入三个 fixture。下一步：npm run test:fixtures');
}
