// scripts/demo.mjs —— 跨平台启动 mock 演示模式（Windows 下 `set VAR=1&&next dev` 很容易写错）
//
// 【为什么这个脚本要在起服务前先"灌"内置样例】
// 演示模式前端**只接受内置样例**（服务端闸门 checkDemoOnly，见 lib/demo.ts），
// 所以 fresh clone 的库是空的时，/api/demo 会返回 E_NO_DEMO_DOC ——
// 用户点"用内置样例开始"，系统说"库里没有样例"，演示走不下去。
//
// 更关键的一点：personas 回放锚定的是**具体 claim_id**。
// 如果 demo 库的 claim 是现场新生成的 UUID，录制好的 personas.json 里的
// opening.claim_id 就指不到任何席位候选 → 评委被丢成 1 位。
// 因此种子必须**原样保留真实抽取时的 claim id / block_idx / quote / dimension / risk**，
// 这样运行时算出的席位与录制时完全一致，mock 回放才接得上。
//
// 灌库是幂等的：判断依据是「种子里的每个 claim id 是否都还在库里」，
// 重启不会重复灌、也不会覆盖用户真实模式下上传的数据（演示模式根本不碰上传）。
//
// 【但"有 claims"不等于"能回放"】
// 11-03 与 11-14 各踩过一次同一个坑：在质疑点页点过「重新抽取」（或真实模式抽过一次），
// 库里的 claim id 就换成了新 UUID，而种子里的 id 才是 personas.json 引用的那批。
// 库里"有 17 条 claims"于是这里直接跳过，回放却一条都对不上 → 建会话 502 E_NO_ANCHOR。
// 所以判据从"有没有 claims"升级成"**种子里的每个 claim id 是否都还在**"：
// 少一个就按种子原样修复（只重写这个 demo 文档的 claims，不碰 blocks/documents）。
//
// 【2026-12-13 W4：从灌一份改成按槽位灌两份】
// 加了「改后样例」之后，这里必须**遍历 DEMO_SAMPLES**，不能写死一个文件名。
// 只灌原版的话，用户在报告页点「改完材料再看一次」会拿不到第二份样例，
// revise 闭环在零 Key 下直接断掉 —— 而这正是 W4 要交付的东西。
// 两份种子各自带**固定的 doc id 与 claim id**（见 scripts/make-revised-seed.mjs 的理由），
// 所以这里不需要为"新 doc 发新 id"做任何事。
//
// 【为什么直接复用产品侧 lib/db.ts 建表】
// 库表是 lib/db.ts 里"首次 q.* 调用时才建"的（懒连接，避开构建期多 worker 抢锁）。
// 这里用产品自己的 q/tx 来读写，表自然就建好了，不必把建表语句抄一遍（抄了必漂移）。

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';

// 允许下面 dynamic import 产品侧 .ts 模块（与 tests/hooks.mjs 同款 resolve 钩子）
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

const { q, tx } = await import('../lib/db.ts');
// 维度对齐的实现在 lib/seed-sync.ts（与 app/api/docs/[id]/claims/route.ts 共用一份）：
// 光在起服务时对齐不够 —— 服务跑起来之后用户在质疑点页点「重新抽取」，
// 新抽出来的 dimension/type 会再次偏离种子，席位又漂。那个入口由路由自己调。
const { syncDemoClaimDims, SEED_PATHS } = await import('../lib/seed-sync.ts');
// 槽位表是唯一的事实源：灌哪几份、各自什么文件名，都以 DEMO_SAMPLES 为准
const { DEMO_SAMPLES } = await import('../lib/demo.ts');

const cwd = process.cwd();

/**
 * 把库内 demo 文档各 claim 的 dimension/type 按种子对齐。
 *
 * 【为什么需要】planSeats（lib/prompts/personas.v1.ts）按 (dimension,type) 计数排席位，
 * 维度按 claim 数降序。库内维度分布一旦比种子旧，席位顺序就会和 personas.json 的录制序
 * （陈·method / 许·engineering / 周·value）错位，路由按索引对齐 fixture↔席位时
 * 会把两位评委的 opening 判到错误席位 → 全对不上 → 评委被丢成 1 位（verify-demo-loop 报
 * "评委数不是 3，疑似锚点失配"）。demo.mjs 旧判据只看"id 在不在"，发现不了这种分布漂移。
 *
 * 实现已抽到 lib/seed-sync.ts（syncDemoClaimDims），因为**只有开机对齐是不够的**：
 * 服务跑起来后用户在质疑点页点「重新抽取」，路由那条路径也得对齐一次，
 * 否则同一个 bug 会在中间过程复发（2026-11-15 录制前就这么塌成 1 位评委）。
 * 这里只保留薄封装，保证两处用的是同一份逻辑，不各写一遍。
 *
 * @returns 对齐了的条数；0 表示本就一致；-1 表示执行失败（已回滚）。
 */
function syncClaimDimTypes(docId) {
  return syncDemoClaimDims(docId);
}

function seedIfMissing() {
  // 按槽位循环：原版 + 改后稿各灌一份。
  // 某一份种子缺失只警告跳过、不阻断另一份 —— 否则"改后稿没生成"会让整个零 Key 演示都起不来，
  // 而那份缺失其实是可修的（python scripts/make-revised-sample.py + node scripts/make-revised-seed.mjs）。
  for (const sample of DEMO_SAMPLES) {
    const seedPath = SEED_PATHS[sample.slot];
    if (!fs.existsSync(seedPath)) {
      console.warn(
        `[demo] 槽位 ${sample.slot}（${sample.label}）的种子缺失：${seedPath}\n` +
          `       跳过这一份。若需要改稿重审：\n` +
          `         python scripts/make-revised-sample.py\n` +
          `         node scripts/dump-revised-blocks.mjs\n` +
          `         node scripts/make-revised-seed.mjs`,
      );
      continue;
    }
    seedOne(sample, seedPath);
  }
}

function seedOne(sample, seedPath) {
  const DEMO_NAME = sample.file;
  const SEED = seedPath;
  if (!fs.existsSync(SEED)) {
    console.warn('[demo] 未找到 seed-demo-data.json，跳过内置样例灌库（零 key 演示可能走不通）。');
    return;
  }
  // q.* 的首次调用会触发 lib/db.ts 的 open() 建表，所以这里不用担心"no such table"
  const existing = q.get(
    `select d.id from documents d
     where d.name = ?
     order by (select count(*) from claims c where c.doc_id = d.id) desc, created_at desc
     limit 1`,
    DEMO_NAME,
  );
  const claimed = existing
    ? Number(q.get('select count(*) as n from claims where doc_id = ?', String(existing.id)).n)
    : 0;

  const seed = JSON.parse(fs.readFileSync(SEED, 'utf8'));

  if (claimed > 0) {
    // 库里已有 claims：只有当种子里的 claim id 一个不少时才算"就绪"。
    // 缺了就说明被重抽打断过锚点（见文件头的说明），按种子原样补回。
    const docId = String(existing.id);
    const live = new Set(q.all('select id from claims where doc_id = ?', docId).map((r) => String(r.id)));
    const missing = seed.claims.filter((c) => !live.has(c.id));
    if (missing.length === 0) {
      // 仅修正旧版内置改稿的固定文案。保留用户重抽的内容和已生成的报告。
      for (const claim of seed.claims.filter((c) => c.isNew)) {
        q.run(
          'update claims set text = ? where doc_id = ? and id = ? and text = ?',
          claim.text, docId, claim.id, '补了留出集，但留出集规模与划分规则仍未交代',
        );
      }
      // 所有 seed id 都在：额外校验维度分布是否也和种子一致。
      // id 在 ≠ 能回放：库内 claim 的 (dimension,type) 若比种子旧，planSeats 排出的席位序
      // 会和 personas.json 录制序错位（陈/许/周 → 落库只剩 1 位，verify-demo-loop 报锚点失配）。
      const n = syncClaimDimTypes(docId);
      if (n > 0) {
        console.log(
          `[demo] 槽位 ${sample.slot}（${sample.file}）：检测到维度分布漂移（${n} 条 dimension/type 与种子不符），已按种子对齐。`,
        );
      } else {
        console.log(`[demo] 槽位 ${sample.slot}（${sample.file}）：已就绪，跳过灌库。`);
      }
      return;
    }
    console.log(
      `[demo] 槽位 ${sample.slot}（${sample.file}）：检测到锚点 id 漂移（种子 ${seed.claims.length} 条里有 ${missing.length} 条已不在库里），按种子修复 claims。`,
    );
    try {
      tx(() => {
        q.run('delete from claims where doc_id = ?', docId);
        for (const c of seed.claims) {
          q.run(
            `insert into claims(id, doc_id, type, text, block_idx, page, section, quote,
                                locator_kind, scope, verified, risk, dimension, created_at)
             values(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            c.id,
            docId,
            c.type,
            c.text,
            c.block_idx,
            c.page,
            c.section,
            c.quote,
            c.locator_kind,
            c.scope,
            c.verified,
            c.risk,
            c.dimension,
            new Date().toISOString(),
          );
        }
      });
      console.log(
        `[demo] 槽位 ${sample.slot}（${sample.file}）：已按种子修复 ${seed.claims.length} 条 claims，personas 回放重新接得上。`,
      );
    } catch (e) {
      console.warn('[demo] 修复 claims 失败（已回滚，不影响真实模式）：', e?.message ?? e);
    }
    return;
  }

  const now = new Date().toISOString();
  try {
    tx(() => {
      q.run(
        `insert into documents(id, name, path, pages, chars, mode, density, status, content_hash, created_at)
         values(?,?,?,?,?,?,?,?,?,?)`,
        seed.doc.id,
        seed.doc.name,
        seed.doc.path,
        seed.doc.pages,
        seed.doc.chars,
        seed.doc.mode,
        seed.doc.density,
        seed.doc.status,
        seed.doc.content_hash,
        now,
      );
      for (const b of seed.blocks) {
        q.run(
          `insert into blocks(id, doc_id, idx, page, section, text, char_len) values(?,?,?,?,?,?,?)`,
          b.id,
          seed.doc.id,
          b.idx,
          b.page,
          b.section,
          b.text,
          b.char_len,
        );
      }
      for (const c of seed.claims) {
        q.run(
          `insert into claims(id, doc_id, type, text, block_idx, page, section, quote,
                              locator_kind, scope, verified, risk, dimension, created_at)
           values(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          c.id,
          seed.doc.id,
          c.type,
          c.text,
          c.block_idx,
          c.page,
          c.section,
          c.quote,
          c.locator_kind,
          c.scope,
          c.verified,
          c.risk,
          c.dimension,
          now,
        );
      }
    });
    console.log(
      `[demo] 槽位 ${sample.slot}（${sample.file}）：已灌入 ${seed.blocks.length} 块 / ${seed.claims.length} 条 claims。`,
    );
  } catch (e) {
    console.warn('[demo] 灌库失败（已回滚，不影响真实模式）：', e?.message ?? e);
  }
}

seedIfMissing();

// 【为什么直接调 node_modules 里的 next，而不是 npx】
// 2026-11-16 录段⑤ 时实测：`npm i` 刚结束的瞬间，npm 还在收尾（写 .bin 目录、跑脚本），
// 此时 `npx next dev` 解析不到本地包，会**联网安装 next@16.4.6**（package.json 锁的是
// 15.5.28）——评委零 key 复现时可能拿到一个完全不同的 Next 版本。
// 直接指到 node_modules/.bin 的真实二进制，npx 的模糊解析就被绕开了：
// 包不存在时这里会明确报 ENOENT，而不是悄悄换一个版本。
// （实测 npm i 完整结束后，demo 8.1s 启动、npx next --version = 15.5.28。）
const { pathToFileURL } = await import('node:url');
const nextCli = path.join(cwd, 'node_modules', 'next', 'dist', 'bin', 'next');
if (!fs.existsSync(nextCli)) {
  console.error(
    `[demo] 找不到 ${nextCli}\n` +
      `       依赖可能还没装完。请先完整跑完 npm i，再执行 npm run demo。\n` +
      `       （不通过 npx 启动是有意的：npm i 刚结束时 npx 会解析不到本地包，` +
      `进而联网安装错误的 Next 版本。）`,
  );
  process.exit(1);
}
void pathToFileURL;

const command = process.argv.includes('--production') ? 'start' : 'dev';
const child = spawn(process.execPath, [nextCli, command], {
  stdio: 'inherit',
  env: { ...process.env, MOCK_LLM: '1' },
});

child.on('exit', (code) => process.exit(code ?? 0));
