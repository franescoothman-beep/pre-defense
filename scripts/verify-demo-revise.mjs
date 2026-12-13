// scripts/verify-demo-revise.mjs —— 零 Key 走通「改稿重审」闭环（W4-D）
//
// 【它验的是什么，为什么必须单独有一个】
// verify-demo-loop.mjs 验的是 quick 闭环；改稿重审是一条**独立的**产品路径：
//   原版材料跑一场 → 出报告 → 拿改后材料再跑一场 → 报告里要有风险分差与质疑点增删。
// 这条路径有四个只有它才会失败的环节，而且**每一个都是静默的**：
//   ① 改后样例没灌进库（种子 UNIQUE 冲突整笔回滚）→ /api/demo?slot=1 取不到 → 点进去空白；
//   ② 改后稿的 personas 取到 slot 0 的人设（锚点是原版 claim id）→ 502 E_NO_ANCHOR；
//      最阴的是"重抽一次又偶发成功"，所以必须**每次都验**；
//   ③ report 复用旧评语 → 页面一边说「本次未再检出」一边引用已被改掉的旧论断；
//   ④ claimDiff 被截断却没自证 → 说「改了 5 条」而真实是 7 条。
// 所以这里把四件事都做成断言，而不是"人工点一遍"。
//
// 用法（先起 MOCK 服务）：
//   MOCK_LLM=1 node node_modules/next/dist/bin/next dev -p 3111
//   BASE=http://127.0.0.1:3111 node scripts/verify-demo-revise.mjs
//
// 退出码：0 = 全通；1 = 任何一条断言不过。

const BASE = process.env.BASE ?? 'http://127.0.0.1:3111';

const ANSWER =
  '这一问我们确实考虑了。原来的 800 条既用于调优又用于报告，确实存在过拟合，' +
  '这一版补了独立留出集与标注一致性检验；留出集规模偏小、划分规则还没写清，' +
  '推广到政务、医疗目前仍只有教务一个域的验证。';

async function streamOnce(sessionId) {
  const res = await fetch(`${BASE}/api/sessions/${sessionId}/stream`);
  if (!res.ok) throw new Error(`stream HTTP ${res.status}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let cur = null;
  let text = '';
  let meta = null;
  let done = null;
  let error = null;
  while (true) {
    const { value, done: eof } = await reader.read();
    if (eof) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) {
      const t = line.trim();
      if (!t) {
        cur = null;
        continue;
      }
      if (t.startsWith(':')) continue;
      if (t.startsWith('event:')) {
        cur = t.slice(6).trim();
        continue;
      }
      if (t.startsWith('data:')) {
        const payload = JSON.parse(t.slice(5).trim());
        if (cur === 'token') text += payload.t ?? '';
        else if (cur === 'meta') meta = payload;
        else if (cur === 'done') done = payload;
        else if (cur === 'error') error = payload;
      }
    }
  }
  return { text, meta, done, error };
}

/** 跑完一整场（quick 或 revise），返回 sessionId 与问了几次 */
async function runSession({ docId, mode, drillFrom, label }) {
  const body = { docId, mode };
  if (drillFrom) body.drillFrom = drillFrom;

  const created = await (
    await fetch(`${BASE}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  ).json();

  if (!created.ok) {
    // 502 E_NO_ANCHOR 是这里最该看懂的失败：说明 personas 的锚点没落在席位候选里
    throw new Error(
      `[${label}] 建会话失败：${created.code} ${created.message}` +
        (created.code === 'E_NO_ANCHOR'
          ? '\n        这通常意味着改后稿的 personas 锚点没对上自己的席位 —— ' +
            '检查 mockBaseOf(\'personas\', slot) 是否传了、以及改后稿的 claim id 是否来自固定种子。'
          : ''),
    );
  }

  const sessionId = created.sessionId;
  const judges = created.personas?.length ?? 0;
  console.log(`[${label}] 会话 ${sessionId.slice(0, 8)} · 评委 ${judges} 位`);
  if (judges !== 3) throw new Error(`[${label}] 评委数不是 3（实得 ${judges}），疑似锚点失配`);

  let asked = 0;
  let answered = 0;

  for (let guard = 0; guard < 40; guard++) {
    const nx = await (await fetch(`${BASE}/api/sessions/${sessionId}/next`, { method: 'POST' })).json();

    if (nx.nextAction === 'report' || nx.state === 'ENDED' || nx.state === 'REPORTED') {
      console.log(`[${label}] → 报告就绪`);
      break;
    }
    if (nx.nextAction === 'answer') {
      const ans = await (
        await fetch(`${BASE}/api/sessions/${sessionId}/answer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ turnId: nx.pendingTurnId, answer: ANSWER, followup: false }),
        })
      ).json();
      if (!ans.ok && ans.code !== 'E_ALREADY_ANSWERED') throw new Error(`[${label}] 回答失败：${JSON.stringify(ans)}`);
      answered++;
      continue;
    }
    if (nx.nextAction === 'stream') {
      const s = await streamOnce(sessionId);
      if (s.error) throw new Error(`[${label}] stream error：${JSON.stringify(s.error)}`);
      if (s.done?.turnId) {
        asked++;
        console.log(`[${label}] 问 ${asked}：${s.meta?.persona ?? '?'} :: ${(s.text || '').slice(0, 30)}`);
        const ans = await (
          await fetch(`${BASE}/api/sessions/${sessionId}/answer`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ turnId: s.done.turnId, answer: ANSWER, followup: false }),
          })
        ).json();
        if (!ans.ok && ans.code !== 'E_ALREADY_ANSWERED') throw new Error(`[${label}] 回答失败：${JSON.stringify(ans)}`);
        answered++;
      }
      continue;
    }
    throw new Error(`[${label}] 未知的 nextAction：${nx.nextAction}`);
  }

  const end = await (await fetch(`${BASE}/api/sessions/${sessionId}/end`, { method: 'POST' })).json();
  if (!end.ok) throw new Error(`[${label}] 出报告失败：${JSON.stringify(end)}`);

  // 【报告读接口的主键是 session_id，不是 report.id】
  // reports 表的主键就是 session_id（一场会话一份报告，见 lib/db.ts），
  // 而 end 的响应里那份是"序列化后的报告行"，没有 id 字段。
  // 我第一次写成 `end.report.id`，取到 undefined，再去 GET /api/reports/undefined → 404 → overallRisk 读不到。
  // 这类"拿错主键"的错只会让脚本假失败，不许把它当成产品缺陷写进结论。
  const reportId = end.reportId ?? end.report?.reportId ?? sessionId;

  return { sessionId, reportId, judges, asked, answered, report: end.report ?? end };
}

async function main() {
  // ── 0. 两份内置样例都要在库里 ────────────────────────────────────────────
  const demo0 = await (await fetch(`${BASE}/api/demo?slot=0`)).json();
  if (!demo0.ok) throw new Error(`[slot 0] /api/demo 失败：${demo0.code} ${demo0.message}`);
  console.log(`[slot 0] ${demo0.name} · ${demo0.claims} 条质疑点 · docId ${demo0.docId.slice(0, 8)}`);
  if (demo0.slot !== 0) throw new Error(`[slot 0] 返回的槽位是 ${demo0.slot}`);
  if (!Array.isArray(demo0.samples) || demo0.samples.length !== 2) {
    throw new Error(`[slot 0] samples 清单应有 2 项，实得 ${demo0.samples?.length}`);
  }

  const demo1 = await (await fetch(`${BASE}/api/demo?slot=1`)).json();
  if (!demo1.ok) {
    throw new Error(
      `[slot 1] 改后样例没灌进库：${demo1.code} ${demo1.message}\n` +
        '        先跑 npm run demo（它会按 DEMO_SAMPLES 循环灌两份）。',
    );
  }
  console.log(`[slot 1] ${demo1.name} · ${demo1.claims} 条质疑点 · docId ${demo1.docId.slice(0, 8)}`);
  if (demo1.slot !== 1) throw new Error(`[slot 1] 返回的槽位是 ${demo1.slot}`);
  if (demo1.docId === demo0.docId) throw new Error('[slot 1] 两个槽位返回了同一个 docId');
  if (demo1.claims !== 17) throw new Error(`[slot 1] 改后稿应有 17 条质疑点，实得 ${demo1.claims}`);

  // ── 1. 原版走一场 quick ─────────────────────────────────────────────────
  const quick = await runSession({ docId: demo0.docId, mode: 'quick', label: 'quick' });

  // 【总分的正确读法】它不在 material_risk 里，而是读接口的 `context.overallRisk`
  // （由 overallOfCells 从落库格子推导，见 app/api/reports/[id]/route.ts）。
  // 我第一次从 `report.material_risk.overall` 取，拿到的是 null —— 那是**我读错了键**，
  // 不是产品没算。这个区别很重要：一个只影响脚本的错，不能写进"产品缺陷"。
  const quickRead = await (await fetch(`${BASE}/api/reports/${quick.reportId}`)).json();
  const qOverall = quickRead?.context?.overallRisk ?? null;
  const qRisk = quick.report.material_risk ?? {};
  console.log(
    `[quick] 报告：material_risk ${Object.keys(qRisk).length} 维 · performance ${Object.keys(quick.report.performance ?? {}).length} 维` +
      ` · 高风险 ${(quick.report.high_risk ?? dailySafe(quick.report)).length} 条 · 总分 ${qOverall}（context.overallRisk）`,
  );
  if (Object.keys(qRisk).length < 4) throw new Error('[quick] material_risk 维度不足 4');
  if (typeof qOverall !== 'number') {
    throw new Error(`[quick] context.overallRisk 不是数字（实得 ${JSON.stringify(qOverall)}）—— 原版材料应当有可计分的质疑点`);
  }

  // ── 2. 改后稿走一场 revise ──────────────────────────────────────────────
  const revise = await runSession({
    docId: demo1.docId,
    mode: 'revise',
    drillFrom: quick.sessionId,
    label: 'revise',
  });

  const report = revise.report;
  const delta = report.delta;
  if (!delta) throw new Error('[revise] 报告里没有 delta —— 改稿重审的核心产物缺失，整条路径等于没打通');

  // ① 分差：至少一维，且都是下降
  const riskRows = delta.risk ?? [];
  console.log(`[revise] delta.risk ${riskRows.length} 维：${riskRows.map((r) => `${r.dimension} ${r.prev}→${r.now}`).join(' / ')}`);
  if (riskRows.length < 1) {
    throw new Error('[revise] delta.risk 为空 —— 要么两侧没有可比维度，要么口径被判成跨口径（caliberMismatch）');
  }
  if (delta.caliberMismatch) {
    throw new Error('[revise] 被判为跨口径（caliberMismatch）—— 同一版代码跑出来的两份报告不该跨口径');
  }
  for (const r of riskRows) {
    if (!(r.now < r.prev)) throw new Error(`[revise] ${r.dimension} 没有下降（${r.prev} → ${r.now}）`);
  }

  // ② 四要素①②：改前 / 改后总览都要在，且改后更低
  console.log(`[revise] 总分 ${delta.prevOverall} → ${delta.nowOverall}`);
  if (typeof delta.prevOverall !== 'number' || typeof delta.nowOverall !== 'number') {
    throw new Error('[revise] prevOverall / nowOverall 缺失 —— 四要素的①②没有数据来源');
  }
  if (!(delta.nowOverall < delta.prevOverall)) {
    throw new Error(`[revise] 改后总分没有下降（${delta.prevOverall} → ${delta.nowOverall}）`);
  }

  // ③ 四要素③：可比较性说明两个数都要有
  console.log(`[revise] 可比 ${delta.comparable}/4 维，其中 ${delta.changed} 个发生变化`);
  if (typeof delta.comparable !== 'number' || typeof delta.changed !== 'number') {
    throw new Error('[revise] comparable / changed 缺失 —— 页面无法说明"可比几维、变了几个"');
  }
  if (delta.changed !== riskRows.length) {
    throw new Error(`[revise] changed=${delta.changed} 与 risk.length=${riskRows.length} 不一致`);
  }

  // ④ 四要素④：质疑点增删 + 截断自证
  const cd = delta.claims;
  if (!cd) throw new Error('[revise] delta.claims 缺失 —— 质疑点增删是四要素的第④项');
  console.log(
    `[revise] 质疑点 ${cd.prevTotal} → ${cd.nowTotal} 条 · 仍在 ${cd.kept} · ` +
      `新出现 ${cd.addedTotal ?? cd.added?.length} · 本次未再检出 ${cd.removedTotal ?? cd.removed?.length} · ` +
      `风险下调 ${cd.riskDownTotal ?? cd.riskDown?.length} · 缺失转可引 ${cd.absenceFilled}`,
  );
  if ((cd.removedTotal ?? 0) < 1) {
    throw new Error('[revise] removedTotal 为 0 —— 改后稿删掉的那条没有体现出来（"本次未再检出"会是空的）');
  }
  if ((cd.addedTotal ?? 0) < 1) {
    throw new Error('[revise] addedTotal 为 0 —— 只有"变好"没有"带出新问题"，这不是真实改稿的样子');
  }
  // 截断自证：数组长度 ≤ maxItems，而 Total 是真实总数
  if ((cd.riskDownTotal ?? 0) > (cd.riskDown?.length ?? 0)) {
    console.log(
      `[revise] 截断自证生效：riskDown 只列 ${cd.riskDown.length} 条，真实总数 ${cd.riskDownTotal} 条`,
    );
  }

  // ── 3. 页面文案：不许出现结论性措辞 ─────────────────────────────────────
  // 这条是诚信底线：模型"没再检出"不等于"已解决"。
  //
  // 【必须先剥掉注释再判】第一版直接在整份源码里找「改掉了」，
  // 结果是**误报**：那四个字恰好出现在一条注释里（注释在解释"为什么不能写改掉了"）。
  // 把守规则的说明当成违规本身，是这类静态检查最常见的假阳性。
  // 正确做法：剥掉 // 行注释与 /* */ 块注释，只判**真正会渲染出来的字符串**。
  const pageSrc = await (await import('node:fs/promises')).readFile('app/report/[id]/page.tsx', 'utf8');
  const codeOnly = pageSrc
    .replace(/\/\*[\s\S]*?\*\//g, '') // 块注释
    .replace(/(^|[^:])\/\/.*$/gm, '$1'); // 行注释（不误伤 http:// 这类）
  // 【为什么「已解决」不在禁用表里 —— 这是一次判据修正，不是放宽】
  // W4-C 加了人工复核三态，其中一个按钮的字面值就是「已解决」（REVIEW_LABEL.solved）。
  // 它出现在**用户可点的位置**，语义是"人来判这条已经解决"——正是本产品要的东西。
  // 被禁的是**系统自己下结论**（"系统说这条已解决"）。两者的区别不在字面，而在说话的主体。
  // 所以判据改准：这里禁系统陈述句里的结论性措辞；
  // 「默认必须是未复核、不许预勾已解决」由 tests/reviews.test.ts 那组单独守。
  const BANNED = ['改掉了', '已修复', '改对了'];
  const hits = BANNED.filter((w) => codeOnly.includes(w));
  if (hits.length > 0) {
    throw new Error(`[文案] 报告页仍含结论性措辞：${hits.join(' / ')} —— 必须改成「本次未再检出」`);
  }
  if (!codeOnly.includes('本次未再检出')) {
    throw new Error('[文案] 报告页没有「本次未再检出」这个措辞 —— 改稿重审的说法还没落地');
  }
  // 「已解决」只允许出现在复核标签的定义处，不许出现在系统结论句里
  const occurrences = [...codeOnly.matchAll(/已解决/g)].length;
  const labelDefs = [...codeOnly.matchAll(/solved:\s*'已解决'/g)].length;
  if (occurrences !== labelDefs) {
    throw new Error(
      `[文案] 「已解决」出现 ${occurrences} 次，但只有 ${labelDefs} 处在 REVIEW_LABEL 定义里 —— 其余属于系统结论句`,
    );
  }
  console.log('[文案] 去掉注释后：无「改掉了/已修复/改对了」，且含「本次未再检出」✓');

  // ── 3b. 四要素必须落在同一个 DOM 块里 ──────────────────────────────────
  // 防"靠滚动截两条"：四要素若分散在两个 section，录制时会被剪成两段，
  // 观众看到的就不是"同屏四要素"。
  const deltaBlock = pageSrc.slice(pageSrc.indexOf('function DeltaBlock'), pageSrc.indexOf('function ', pageSrc.indexOf('function DeltaBlock') + 10));
  for (const [name, needle] of [
    ['①改前风险', 'delta.prevOverall'],
    ['②改后风险', 'delta.nowOverall'],
    ['③可比性', 'delta.comparable'],
    ['④质疑点增删', '本次未再检出'],
  ]) {
    if (!deltaBlock.includes(needle)) {
      throw new Error(`[四要素] DeltaBlock 里找不到 ${name}（应含 \`${needle}\`）`);
    }
  }
  if (!deltaBlock.includes('id="delta"')) {
    throw new Error('[四要素] DeltaBlock 的 section 没有 id="delta" —— 无法被直接引用与探针定位');
  }
  if (!deltaBlock.includes('removedTotal')) {
    throw new Error('[截断自证] DeltaBlock 没有用 *Total 字段 —— 会在"共 7 条"时写成"5 条"');
  }
  console.log('[四要素] ①②③④ 全在同一个 DeltaBlock 内，且用了 *Total 自证截断 ✓');

  // ── 4. 幂等：同一份报告读两次字节级一致 ─────────────────────────────────
  const read = async () => JSON.stringify(await (await fetch(`${BASE}/api/reports/${revise.reportId}`)).json());
  const r1 = await read();
  const r2 = await read();
  if (r1 !== r2) throw new Error('[幂等] 同一份报告两次读取不一致 —— 报告不是稳定证据');
  console.log('[幂等] 同一份报告两次读取字节级一致 ✓');

  console.log('');
  console.log(
    `[OK] 零 Key 改稿重审闭环走通：quick ${quick.asked} 问 / ${quick.judges} 评委 · ` +
      `revise ${revise.asked} 问 / ${revise.judges} 评委 · ` +
      `delta ${riskRows.length} 维 · 总分 ${delta.prevOverall}→${delta.nowOverall} · ` +
      `未再检出 ${cd.removedTotal} 条 / 新出现 ${cd.addedTotal} 条`,
  );
}

/** 兜底：报告里 high_risk 与 highRisk 两种键名都认 */
function dailySafe(report) {
  return report.high_risk ?? report.highRisk ?? [];
}

main().catch((e) => {
  console.error('[FAIL]', e.message);
  process.exit(1);
});
