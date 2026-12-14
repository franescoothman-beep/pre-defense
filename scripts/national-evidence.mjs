import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { absenceScopeIsValid, attachLocator, verifyQuote } from '../lib/locator.ts';
import { callLLM } from '../lib/llm.ts';
import { paragraphsToBlocks } from '../lib/parse.ts';
import { batchesOf, buildClaimsUser, CLAIMS_SYSTEM, ClaimsSchema } from '../lib/prompts/claims.v1.ts';
import { aggregateMaterialRisk, overallOfCells } from '../lib/report.ts';

const outDir = 'docs/eval/national';
const hash = (input) => createHash('sha256').update(input).digest('hex');
const save = (name, data) => writeFile(`${outDir}/${name}.json`, JSON.stringify(data, null, 2) + '\n');
const baseline = `你是严格的答辩评委。请根据下面有块号的材料提出最多六项有依据的质疑。
每条声明 kind 为 quote 或 absence。quote 必须从该块连续逐字复制，不改写、不跨段，填写原文和它的 block_idx。
absence 用于关键内容缺失，quote 留空，填写相关的 block_idx 和你检查的真实章节范围 scope。请只输出 JSON 对象，结构为 {"claims":[{"kind":"quote","block_idx":0,"quote":"原文","scope":"","text":"质疑"}]}。`;
const baselineSchema = z.object({ claims: z.array(z.object({
  kind: z.enum(['quote', 'absence']), block_idx: z.number().int(),
  quote: z.string().optional(), scope: z.string().optional(), text: z.string(),
})) });

await mkdir(outDir, { recursive: true });
const inputsPath = `${outDir}/inputs.json`;
if (process.argv.includes('--prepare')) {
  const m1 = JSON.parse(await readFile('scripts/seed-demo-data.json', 'utf8')).blocks;
  const tech = await readFile('docs/technical-doc.md', 'utf8');
  const start = tech.indexOf('## 3.4 锚点模型');
  const end = tech.indexOf('## 3.5', start);
  assert.ok(start >= 0 && end > start, 'M2 章节不存在');
  const m2 = paragraphsToBlocks(tech.slice(start, end).split(/\r?\n/).filter(Boolean))
    .filter((block) => block.text.trim().length >= 12).slice(0, 10).map((block, idx) => ({ ...block, idx }));
  assert.equal(m2.length, 10);
  await save('inputs', Object.entries({ M1: m1, M2: m2 }).map(([name, blocks]) => ({
    name, sha256: hash(JSON.stringify(blocks)), blocks, batches: batchesOf(blocks),
  })));
  await save('protocol', {
    date: '2026-12-14', temperature: 0.1, m1ProductRuns: 3, m2ProductRuns: 1,
    baselineRunsPerMaterial: 1, rangeLimit: 10,
    productSystemSha256: hash(CLAIMS_SYSTEM), baselineSystemSha256: hash(baseline),
  });
  console.log(`评测输入已保存到 ${inputsPath}`);
  process.exit(0);
}

if (process.argv.includes('--check')) {
  const cases = JSON.parse(await readFile(inputsPath, 'utf8'));
  for (const input of cases) {
    assert.equal(hash(JSON.stringify(input.blocks)), input.sha256);
    assert.deepEqual(input.batches, batchesOf(input.blocks));
    assert.ok(input.blocks.every((b, i) => b.idx === i));
    const batch = input.batches.at(-1);
    const id = batch.at(-1);
    const claim = { kind: 'quote', block_idx: id, quote: input.blocks[id].text.slice(0, 24) };
    const result = metrics([{claim, batch}, {claim: {...claim, block_idx: batch[0] - 1}, batch},
      {claim: {...claim, quote: ''}, batch}], input.blocks);
    assert.deepEqual(result, { declaredBlock: [1,3], anyInputBlock: [2,3], location: [2,3] });
    console.log(input.name, result);
  }
  process.exit(0);
}
const offline = process.argv.includes('--replay');
assert.ok(offline || process.argv.includes('--run'), '使用 --replay 离线复算，或 --run 重新采样');
if (!offline) {
assert.ok(process.env.DEEPSEEK_API_KEY, '需要配置 DEEPSEEK_API_KEY');
const base = new URL(process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com');
assert.equal(base.origin, 'https://api.deepseek.com', '正式评测只向 DeepSeek 官方服务发送材料');
assert.ok(!base.username && !base.password && !base.search && !base.hash);
process.env.MOCK_LLM = '0';
}
const inputs = JSON.parse(await readFile(inputsPath, 'utf8'));
const protocol = JSON.parse(await readFile(`${outDir}/protocol.json`, 'utf8'));
assert.equal(hash(CLAIMS_SYSTEM), protocol.productSystemSha256);
assert.equal(hash(baseline), protocol.baselineSystemSha256);
for (const input of inputs) {
  assert.equal(hash(JSON.stringify(input.blocks)), input.sha256);
  assert.deepEqual(input.batches, batchesOf(input.blocks));
  assert.ok(input.blocks.every((b, i) => b.idx === i));
}

// 记录正文与响应，不记录认证头。逐次落盘，调用失败时保留已完成的批次。
const capture = [];
const providerFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  const target = new URL(url);
  assert.ok(!offline, '离线复算禁止联网');
  assert.equal(target.origin, 'https://api.deepseek.com');
  assert.ok(capture.length < 24, '调用预算已用完');
  const request = JSON.parse(options.body);
  assert.equal(request.temperature, protocol.temperature);
  const attempt = { request, promptSha256: hash(JSON.stringify(request.messages)), at: new Date().toISOString() };
  capture.push(attempt);
  try {
    const response = await providerFetch(url, { ...options, redirect: 'error' });
    attempt.status = response.status;
    if (response.ok) {
      const payload = await response.clone().json();
      attempt.response = { model: payload.model, usage: payload.usage, content: payload.choices?.[0]?.message?.content };
    }
    return response;
  } catch (error) {
    attempt.error = error.cause?.code ?? error.name;
    throw error;
  }
};

function metrics(rows, blocks) {
  const quotes = rows.filter(({ claim }) => claim.kind === 'quote');
  const matches = (block, quoted) => verifyQuote([{ ...block, idx: 0 }], 0, quoted ?? '').verified === 1;
  return {
    declaredBlock: [quotes.filter(({ claim, batch }) => batch.includes(claim.block_idx)
      && blocks.some((block) => block.idx === claim.block_idx && matches(block, claim.quote))).length, quotes.length],
    anyInputBlock: [quotes.filter(({ claim }) => blocks.some((block) => matches(block, claim.quote))).length, quotes.length],
    location: [rows.filter(({ claim, batch }) => batch.includes(claim.block_idx)
      && (claim.kind === 'quote' || absenceScopeIsValid(blocks, claim.scope, claim.block_idx))).length, rows.length],
  };
}

async function sample(input, side, run) {
  const id = `${input.name}-${side}-${run}`;
  const saved = offline ? JSON.parse(await readFile(outDir + '/' + id + '.json', 'utf8')) : null;
  if (offline) {
    assert.equal(saved.complete, true);
    assert.equal(saved.inputSha256, input.sha256);
    assert.equal(saved.batches.length, input.batches.length);
  }
  const rows = [];
  const batches = [];
  for (const [index, batch] of input.batches.entries()) {
    if (offline) {
      const record = saved.batches[index];
      assert.deepEqual(record.batch, batch);
      assert.equal(record.metadata.mock, false);
      const last = record.attempts.at(-1);
      assert.equal(last.status, 200);
      assert.equal(last.promptSha256, hash(JSON.stringify(last.request.messages)));
      const schema = side === 'product' ? ClaimsSchema : baselineSchema;
      const { extractJson } = await import('../lib/llm.ts');
      const { claims } = schema.parse(extractJson(last.response.content));
      rows.push(...claims.map((claim) => ({claim, batch})));
      continue;
    }
    const start = capture.length;
    try {
      const result = await callLLM({
        sessionKey: id, phase: 'claims',
        system: side === 'product' ? CLAIMS_SYSTEM : baseline,
        user: side === 'product'
          ? buildClaimsUser(input.blocks, batch)
          : buildClaimsUser(input.blocks, batch).split('\n').slice(0, -1).join('\n'),
        schema: side === 'product' ? ClaimsSchema : baselineSchema,
        temperature: protocol.temperature,
      });
      assert.equal(result.meta.mock, false);
      rows.push(...result.data.claims.map((claim) => ({ claim, batch })));
      batches.push({ index, batch, metadata: result.meta, attempts: capture.slice(start) });
    } catch (error) {
      batches.push({ index, batch, error: error.code ?? error.name, attempts: capture.slice(start) });
      await save(id, { complete: false, batches });
      console.log(`${id} 批 ${index + 1} 调用失败 · ${error.code ?? error.name} · ${capture.slice(start).map((item) => item.status ?? item.error ?? '?').join(', ')}`);
      return null;
    }
    await save(id, { complete: false, batches });
  }
  const claims = rows.flatMap(({ claim, batch }, index) => {
    if (side !== 'product' || !batch.includes(claim.block_idx)) return [];
    const { locator, result } = attachLocator(input.blocks, claim);
    if (!locator) return [];
    return [{ id: String(index), dimension: claim.dimension, risk: claim.risk,
      locator_kind: locator.kind, verified: result.verified,
      scopeValid: locator.kind === 'absence' ? absenceScopeIsValid(input.blocks, locator.scope, locator.blockIdx) : undefined }];
  });
  const cells = side === 'product' ? aggregateMaterialRisk(claims) : [];
  const result = { complete: true, inputSha256: input.sha256, counts: metrics(rows, input.blocks),
    risk: overallOfCells(cells), cells, batches };
  if (offline) {
    assert.deepEqual(result.counts, saved.counts);
    assert.deepEqual(result.cells, saved.cells);
    assert.equal(result.risk, saved.risk);
  } else await save(id, result);
  console.log(id, result.counts, 'risk=', result.risk);
  return { id, counts: result.counts, risk: result.risk };
}

const results = [];
for (const input of inputs) {
  const runs = input.name === 'M1' ? protocol.m1ProductRuns : protocol.m2ProductRuns;
  for (const [side, count] of [['product', runs], ['baseline', protocol.baselineRunsPerMaterial]]) {
    for (let run = 1; run <= count; run++) {
      const result = await sample(input, side, run);
      if (!result) {
        await save('summary', { complete: false, results });
        process.exit(1);
      }
      results.push(result);
    }
  }
}
const risks = results.filter((result) => result.id.startsWith('M1-product-')).map((result) => result.risk);
const range = risks.every(Number.isFinite) ? Math.max(...risks) - Math.min(...risks) : null;
const summary = { complete: true, results, stability: { risks, range, rangeLimit: protocol.rangeLimit } };
if (offline) {
  assert.deepEqual(summary, JSON.parse(await readFile(outDir + '/summary.json', 'utf8')));
  console.log('离线复算通过，M1 极差', range);
} else await save('summary', summary);
