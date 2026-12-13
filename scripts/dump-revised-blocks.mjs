// scripts/dump-revised-blocks.mjs —— 用**产品自己的解析器**导出「改后稿」的 blocks
//
// 【为什么不手写 blocks.json】
// 原版 sample-paper.blocks.json 是手写的（scripts/make-demo-fixtures.py），
// 那份能对上，只因为当时作者照着自己的猜测抄了段落切分结果。
// 改后稿多出几句话，手抄一次就大概率漂移 —— 而 blocks 一旦与 docx 真实解析结果不同，
// claim 的 quote 就会在运行时机检失败（verified=0），风险分全部失效，
// 表现为「改完材料后风险反而爆表」。所以这里不用手写，直接调 lib/extract.ts。
//
// 用法（在 rehearsal 目录下）：
//   node scripts/dump-revised-blocks.mjs
// 产物：fixtures/demo/sample-paper.revised.blocks.json

import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';

// 允许 dynamic import 产品侧 .ts 模块（与 tests/hooks.mjs 同款 resolve 钩子）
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

const { extract } = await import('../lib/extract.ts');

const cwd = process.cwd();
const src = path.join(cwd, 'fixtures', 'demo', 'sample-paper.revised.docx');
if (!fs.existsSync(src)) {
  console.error(`[revised-blocks] 找不到 ${src}\n        先跑 python scripts/make-revised-sample.py`);
  process.exit(1);
}

const bytes = new Uint8Array(fs.readFileSync(src));
const parsed = await extract('docx', bytes);

const out = path.join(cwd, 'fixtures', 'demo', 'sample-paper.revised.blocks.json');
fs.writeFileSync(
  out,
  JSON.stringify(
    {
      // 记下来源与产物指纹，便于日后核对「这份 blocks 是不是由这份 docx 解析出来的」
      source: 'sample-paper.revised.docx',
      mode: parsed.mode,
      density: parsed.density,
      chars: parsed.chars,
      blocks: parsed.blocks,
    },
    null,
    2,
  ),
);

console.log(`[revised-blocks] ${parsed.blocks.length} 块 / ${parsed.chars} 字 → ${out}`);
for (const b of parsed.blocks) {
  console.log(`  [${b.idx}] ${b.section ?? '—'} :: ${b.text.slice(0, 40)}${b.text.length > 40 ? '…' : ''}`);
}
