// scripts/_check-revise-delta.mjs —— 用产品纯函数实算「原版 → 改后」的风险分与 delta
//
// 只读仓库、不写任何文件。用途：确认 W4 的演示数字（改后要真的降，且降得能讲清楚）。
// 用法：node scripts/_check-revise-delta.mjs

import fs from 'node:fs';
import path from 'node:path';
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

const { aggregateMaterialRisk, overallOfCells, computeDelta, claimDiffOf, DIMENSIONS } = await import('../lib/report.ts');
const { planSeats } = await import('../lib/prompts/personas.v1.ts');

const cwd = process.cwd();
const prev = JSON.parse(fs.readFileSync(path.join(cwd, 'scripts', 'seed-demo-data.json'), 'utf8'));
const now = JSON.parse(fs.readFileSync(path.join(cwd, 'scripts', 'seed-demo-data.revised.json'), 'utf8'));

const toRows = (s) =>
  s.claims.map((c) => ({
    id: c.id,
    dimension: c.dimension,
    risk: c.risk,
    verified: c.verified,
    locator_kind: c.locator_kind,
  }));

const prevCells = aggregateMaterialRisk(toRows(prev));
const nowCells = aggregateMaterialRisk(toRows(now));

const fmt = (cells) =>
  DIMENSIONS.map((d) => {
    const c = cells.find((x) => x.dimension === d);
    return `${d}=${c.risk_score === null ? 'null' : c.risk_score}(scored ${c.scored ?? '-'}/${c.claims})`;
  }).join('  ');

console.log('原版  ', fmt(prevCells), ' 总分', overallOfCells(prevCells));
console.log('改后  ', fmt(nowCells), ' 总分', overallOfCells(nowCells));
console.log('');

const delta = computeDelta('revise', prevCells, nowCells, null, null);
console.log('delta.risk =', JSON.stringify(delta.risk));
console.log('');

const brief = (s) =>
  s.claims.map((c) => ({
    id: c.id,
    dimension: c.dimension,
    risk: c.risk,
    text: c.text,
    quote: c.quote,
    locator_kind: c.locator_kind,
  }));
const diff = claimDiffOf(brief(prev), brief(now), 99);
console.log(
  'diff =',
  JSON.stringify({
    prevTotal: diff.prevTotal,
    nowTotal: diff.nowTotal,
    kept: diff.kept,
    added: diff.added.length,
    removed: diff.removed.length,
    riskDown: diff.riskDown.length,
    riskUp: diff.riskUp.length,
    absenceFilled: diff.absenceFilled,
    absenceIntroduced: diff.absenceIntroduced,
  }),
);
console.log('added  :', diff.added.map((c) => c.text));
console.log('removed:', diff.removed.map((c) => c.text));
console.log('');

for (const [label, s] of [['原版', prev], ['改后', now]]) {
  const seats = planSeats(s.claims, 3);
  console.log(
    `${label} 席位 `,
    seats.map((x) => `${x.dim}·${x.type}[${x.candidates.map((c) => c.id.slice(0, 8)).join(',')}]`).join('  '),
  );
}
