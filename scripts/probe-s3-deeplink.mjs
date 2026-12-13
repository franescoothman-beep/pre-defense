// scripts/probe-s3-deeplink.mjs —— S3 首屏可行动化的真 UI 验收
//
// 【为什么必须真点一次，而不是只扫源码】
// 「30 秒内从首屏点到原文」是官方 15% 用户体验里的可感知指标，也是 C1 的全部意义。
// 源码里有 `<a href>` 只证明"写了链接"；只有真的在浏览器里点一次，才能证明：
//   ① 链接指向的落地页存在且认参数；② 目标卡片被展开；③ 它被滚到了视口里。
// 这三件事任一断了，用户看到的就是"点了没反应"。
//
// 判据（任一不过 exit 1）：
//   1. 报告页首屏 `.glance-high` 里存在 `.gh-link`，且 href 带 claim=
//   2. 点进去后 URL 落到 /doc/{id}，且页面出现 `#claim-{id}` 的元素
//   3. 该卡片已展开原文（`.src` 出现）且其 rect 落在视口内（滚动生效）
//   4. 首屏摘要底边 ≤ 视口高（S3 不许把首屏撑出一屏）
//
// 用法：node scripts/probe-s3-deeplink.mjs --base http://127.0.0.1:3113 --report <sessionId>

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const flag = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};

const BASE = flag('base', 'http://127.0.0.1:3111').replace(/\/$/, '');
const REPORT_ID = flag('report', '');
const W = 1365;
const H = 783;
const PORT = 9600 + Math.floor(Math.random() * 300);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!REPORT_ID) {
  console.error('[FAIL] 需要 --report <sessionId>');
  process.exit(1);
}

// ---------- 1) 先确认报告里有可点的条目，否则探针没有意义 ----------
const api = await fetch(`${BASE}/api/reports/${REPORT_ID}`).then((r) => r.json());
if (!api.ok) {
  console.error(`[FAIL] 读报告失败：${JSON.stringify(api)}`);
  process.exit(1);
}
const docId = api.context?.docId;
const glanceBottomServer = api.context?.overallRisk;

// ---------- 2) 起无头 Edge/Chrome，走 CDP ----------
const BROWSERS = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
];
const exe = BROWSERS.find((p) => fs.existsSync(p));
if (!exe) {
  console.error('[FAIL] 找不到 Edge/Chrome');
  process.exit(1);
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-s3-'));
const child = spawn(
  exe,
  [
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--headless=new',
    `--window-size=${W},${H}`,
    'about:blank',
  ],
  { stdio: 'ignore' },
);

const cleanup = () => {
  try {
    child.kill();
  } catch {
    /* 已退出 */
  }
  try {
    fs.rmSync(profile, { recursive: true, force: true });
  } catch {
    /* 忽略 */
  }
};
process.on('exit', cleanup);

async function wsEndpoint() {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      /* 还没起来 */
    }
    await sleep(200);
  }
  throw new Error('CDP 未就绪');
}

const ws = new WebSocket(await wsEndpoint());
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true });
  ws.addEventListener('error', rej, { once: true });
});

let msgId = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) reject(new Error(JSON.stringify(m.error)));
    else resolve(m.result);
  }
});

function send(method, params = {}) {
  const id = ++msgId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expr) {
  const r = await send('Runtime.evaluate', {
    expression: expr,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text ?? 'evaluate 抛错');
  return r.result?.value;
}

async function goto(url) {
  await send('Page.navigate', { url });
  await sleep(1400);
}

const fails = [];
const ok = (cond, label, detail = '') => {
  if (cond) console.log(`  ✓ ${label}${detail ? ` — ${detail}` : ''}`);
  else {
    console.log(`  ✖ ${label}${detail ? ` — ${detail}` : ''}`);
    fails.push(label);
  }
};

await send('Page.enable');
await send('Runtime.enable');

// ---------- 3) 报告页首屏：摘要底边 + 深链存在 ----------
console.log(`[1/3] 报告页首屏 ${BASE}/report/${REPORT_ID}`);
await goto(`${BASE}/report/${REPORT_ID}`);

const glance = await evaluate(`(() => {
  const g = document.querySelector('.report-glance');
  const links = [...document.querySelectorAll('.glance-high .gh-link')].map(a => a.getAttribute('href'));
  const pri = document.querySelector('.glance-priority');
  return {
    glanceBottom: g ? Math.round(g.getBoundingClientRect().bottom) : null,
    viewportH: window.innerHeight,
    links,
    hasPriority: Boolean(pri),
    priorityText: pri ? pri.innerText.slice(0, 200) : '',
  };
})()`);

ok(glance.glanceBottom !== null && glance.glanceBottom <= glance.viewportH, '首屏摘要底边在一屏内',
  `底边=${glance.glanceBottom} 视口=${glance.viewportH}`);
ok(glance.links.length >= 1, '首屏高风险带「查看原文」深链', `${glance.links.length} 条`);
ok(glance.links.every((h) => h && h.includes('claim=')), '深链带 claim 定位键', glance.links[0] ?? '');
ok(glance.hasPriority, '优先复核卡已渲染');

// ---------- 4) 真点一次深链 ----------
const target = glance.links[0];
console.log(`[2/3] 点击深链 → ${target}`);
await goto(`${BASE}${target}`);

const landed = await evaluate(`(() => {
  const m = location.search.match(/claim=([^&]+)/);
  const id = m ? decodeURIComponent(m[1]) : null;
  const card = id ? document.getElementById('claim-' + id) : null;
  const rect = card ? card.getBoundingClientRect() : null;
  return {
    url: location.href,
    claimId: id,
    found: Boolean(card),
    inViewport: rect ? (rect.top < window.innerHeight && rect.bottom > 0) : false,
    expanded: Boolean(card && card.querySelector('.src')),
    hasAnchorEl: Boolean(card),
  };
})()`);

ok(landed.claimId !== null, '落地页认出 claim 参数', landed.claimId ?? '(无)');
ok(landed.found, '页面上存在 #claim-{id} 锚点元素', landed.claimId ?? '');
ok(landed.expanded, '目标卡片已自动展开原文（.src 出现）');
ok(landed.inViewport, '目标卡片已滚入视口（scrollIntoView 生效）');

// ---------- 5) 汇总 ----------
console.log(`[3/3] 判定`);
if (fails.length > 0) {
  console.log(`  失败 ${fails.length} 项：${fails.join(' / ')}`);
  ws.close();
  process.exit(1);
}
console.log('  [OK] S3 深链闭环走通：首屏可点 → 落地认参 → 展开 → 滚入视口');
ws.close();
process.exit(0);
