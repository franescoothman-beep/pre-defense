// 用已冻结的请求和响应复算。记录原始字符串、归一化和正式规则的差别。
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { extractJson } from '../lib/llm.ts';
import { verifyQuote } from '../lib/locator.ts';
import { hits } from '../lib/normalize.ts';

const dir = new URL('../docs/eval/national/', import.meta.url);
const read = name => readFile(new URL(name, dir), 'utf8');
const manifest = JSON.parse(await read('manifest.json'));
const data = {};
for (const [name, info] of Object.entries(manifest)) {
  const raw = await read(name);
  assert.equal(createHash('sha256').update(raw).digest('hex'), info.sha256, name);
  data[name] = JSON.parse(raw);
}

const result = [];
for (const { id, counts } of data['summary.json'].results) {
  const { blocks } = data['inputs.json'].find(input => id.startsWith(input.name + '-'));
  const { batches } = data[id + '.json'];
  const quotes = batches.flatMap(({ batch, attempts }) => {
    const { claims } = extractJson(attempts.at(-1).response.content);
    return claims.filter(c => c.kind === 'quote').map(c => {
      const idx = c.block_idx;
      const quote = c.quote ?? '';
      const text = blocks[idx]?.text ?? '';
      const valid = batch.includes(idx) && !!text;
      const exact = valid && !!quote.trim() && text.includes(quote);
      const normalized = valid && hits(text, quote);
      const check = verifyQuote([{ idx: 0, text }], 0, quote);
      return { idx, quote, exact, normalized, pass: valid && check.verified === 1,
        reason: valid ? check.reason : '块号不在本批次' };
    });
  });
  const passing = quotes.filter(q => q.pass);
  assert.deepEqual([passing.length, quotes.length], counts.declaredBlock, id);
  const distinct = rows => [...new Set(rows.map(q => q.idx))].sort((a,b) => a-b);
  const total = new Set(batches.flatMap(b => b.batch)).size;
  const entry = { id, total, exact: quotes.filter(q => q.exact).length,
    normalized: quotes.filter(q => q.normalized).length, passed: passing.length,
    quotedBlocks: distinct(passing), quotes };
  result.push(entry);
}
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log('| 记录 | 原串出现 | 归一化后出现 | 正式通过 | 通过引文覆盖块数 / 输入块数 |');
  console.log('|---|---:|---:|---:|---:|');
  for (const r of result) {
    const n = r.quotes.length;
    console.log(`| ${r.id} | ${r.exact}/${n} | ${r.normalized}/${n} | ${r.passed}/${n} | ${r.quotedBlocks.length}/${r.total} |`);
  }
  for (const r of result) {
    for (const q of r.quotes.filter(q => !q.pass || !q.exact)) {
      console.log(`\n${r.id} · 块号 ${q.idx} · 「${q.quote}」 · ${q.reason}`);
    }
  }
}
