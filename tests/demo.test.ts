import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  isDemoSample,
  checkDemoOnly,
  sha256Of,
  demoHashes,
  resetDemoHashes,
  DEMO_FILES,
} from '../lib/demo.ts';
import { resetMode } from '../lib/mode.ts';

/**
 * 「MOCK 演示模式只允许内置样例」的测试（§3.9 前提①）。
 *
 * 最重要的一条：**服务端必须自己拦**，不能只靠前端置灰。
 * 绕过前端有无数种办法（curl、禁用 JS、改 JS），
 * 若服务端照单全收，mock 就会拿用户的无关材料回放内置样例的剧本 ——
 * 表现为"凭我这份简历，评委却在问论文里的 1240 条数据"。
 *
 * 注：模式现在由 lib/mode.ts 统一出口决定（env 定默认值 + 运行期可覆盖）。
 * 这些用环境变量驱动的用例必须先 resetMode() —— 否则同进程里若有别的用例
 * 设过运行期覆盖，改 env 不会生效，用例就会假失败。
 */

const mindBytes = new TextEncoder().encode('这是一份用户的真实简历，不是内置样例。');

test('isDemoSample：内置样例的字节 → true', () => {
  const bytes = new Uint8Array(fs.readFileSync(path.join('fixtures', 'demo', 'sample-paper.docx')));
  assert.equal(isDemoSample(bytes), true);
});

test('isDemoSample：非样例字节 → false（哪怕扩展名一样）', () => {
  // 关键：判据是**字节哈希**，不是文件名/扩展名。
  // 用户完全可以把自己的简历改名成 sample-paper.docx，那也必须被拦。
  assert.equal(isDemoSample(mindBytes), false);
});

test('isDemoSample：同一份样例改名后仍然命中（哈希与文件名无关）', () => {
  const bytes = new Uint8Array(fs.readFileSync(path.join('fixtures', 'demo', 'sample-paper.docx')));
  assert.equal(isDemoSample(bytes), true, '内容相同就应当认');
});

test('checkDemoOnly：非 mock 模式一律放行（真实模式必须接受任何合法文件）', () => {
  const prev = process.env.MOCK_LLM;
  process.env.MOCK_LLM = '0';
  resetMode();
  try {
    assert.equal(checkDemoOnly(mindBytes, 'my-resume.pdf'), null, '真实模式不能因为演示约束被收紧');
  } finally {
    resetMode();
    if (prev === undefined) delete process.env.MOCK_LLM;
    else process.env.MOCK_LLM = prev;
  }
});

test('checkDemoOnly：mock 模式下非样例 → 拒绝，且错误码与文案可读', () => {
  const prev = process.env.MOCK_LLM;
  process.env.MOCK_LLM = '1';
  resetMode();
  try {
    const r = checkDemoOnly(mindBytes, 'my-resume.pdf');
    assert.ok(r, '必须拒绝');
    assert.equal(r.code, 'E_MOCK_NOT_DEMO');
    assert.ok(r.message.includes('仅支持内置样例'), '文案要点明原因');
    assert.ok(r.message.includes('MOCK_LLM'), '文案要给出可操作的下一步');
  } finally {
    resetMode();
    if (prev === undefined) delete process.env.MOCK_LLM;
    else process.env.MOCK_LLM = prev;
  }
});

test('checkDemoOnly：mock 模式下样例本身 → 放行', () => {
  const prev = process.env.MOCK_LLM;
  process.env.MOCK_LLM = '1';
  resetMode();
  try {
    const bytes = new Uint8Array(fs.readFileSync(path.join('fixtures', 'demo', 'sample-paper.docx')));
    assert.equal(checkDemoOnly(bytes, 'sample-paper.docx'), null);
  } finally {
    resetMode();
    if (prev === undefined) delete process.env.MOCK_LLM;
    else process.env.MOCK_LLM = prev;
  }
});

test('demoHashes：至少有 1 个内置样例哈希（文件缺失时不能静默为空还放行一切）', () => {
  resetDemoHashes();
  const hashes = demoHashes();
  assert.ok(hashes.size >= 1, `内置样例哈希为空（DEMO_FILES=${DEMO_FILES.join(',')}）`);
});

test('sha256Of：与 node:crypto 一致（防止实现漂移）', () => {
  assert.equal(sha256Of(mindBytes), createHash('sha256').update(mindBytes).digest('hex'));
});

test('服务端拦截已接进 POST /api/docs（不是只改前端）', () => {
  // 这条是"防绕过"的静态证据：路由里必须真的调用 checkDemoOnly。
  const src = fs.readFileSync('app/api/docs/route.ts', 'utf8');
  assert.ok(src.includes('checkDemoOnly'), '路由必须调用 checkDemoOnly');
  assert.ok(/if\s*\(demoGuard\)/.test(src), '必须按守卫结果拒绝');
  // 拦截点必须在 extract 之前：不合规文件连解析都不做
  const guardIdx = src.indexOf('checkDemoOnly(');
  const extractIdx = src.indexOf('extract(');
  assert.ok(guardIdx > 0 && extractIdx > 0, '两处都应存在');
  assert.ok(guardIdx < extractIdx, '演示守卫必须在解析之前（先拒掉，别白解析）');
});

test('前端：演示模式下是**白名单**而不是禁用（W4 改写：旧断言是本改动的直接阻碍）', () => {
  // 【2026-12-13 W4 为什么必须改这条断言，而不是绕开它】
  // 旧版本钉住的是 `disabled={mockMode}` —— 演示模式下把 file input 整体禁用。
  // 那条断言在当时是对的（"不静默接手"），但加了改后稿之后它变成了**产品阻碍**：
  // 前端全禁 → 改后样例没有入口，用户只能靠 URL 直达，revise 闭环在零 Key 下断掉。
  // D2 的语义本来就是"白名单"而不是"禁用"：接受但会校验，选到别的文件由
  // 服务端 checkDemoOnly 返回 E_MOCK_NOT_DEMO 并在 fail 区展示。
  // 所以这里改成断言「不再禁用 + 有白名单说明 + 有两份入口」，
  // 并把"服务端仍会拦"的静态证据保留在下面另一条用例里。
  const src = fs.readFileSync('app/upload/page.tsx', 'utf8');
  assert.ok(src.includes('mockMode'), '必须有演示模式标记');
  assert.ok(
    !src.includes('disabled={mockMode}'),
    'file input 不能再被演示模式整体禁用 —— 否则改后样例没有入口（见注释）',
  );
  assert.ok(src.includes('演示模式只支持两份内置样例'), '必须说明白名单是哪两份');
  assert.ok(src.includes('改后样例'), '必须点明改后样例的用途（改稿重审）');
  // 拦到别的文件之后要给下一步：服务端会说明原因，前端负责展示
  assert.ok(src.includes('E_MOCK_NOT_DEMO') || src.includes('fail'), '被拒时要有可读的失败展示');
});

test('前端：两份样例各自有入口（原版 / 改后），缺失的那份标可见', () => {
  const src = fs.readFileSync('app/upload/page.tsx', 'utf8');
  assert.ok(src.includes('demoSamples'), '要按 samples 清单渲染，而不是只取一份');
  assert.ok(src.includes('slot === 1'), '改后样例要有自己的入口文案');
  assert.ok(src.includes('is-missing') || src.includes('missing'), '缺失的那份要标出来，不能静默消失');
});

test('/api/demo：支持 ?slot= 且返回 samples 清单（改后样例靠它进得去）', () => {
  const src = fs.readFileSync('app/api/demo/route.ts', 'utf8');
  assert.ok(src.includes("searchParams.get('slot')"), '必须支持按槽位取');
  assert.ok(src.includes('samples'), '必须返回清单，前端要同时列两条入口');
  assert.ok(src.includes('E_BAD_SLOT'), '越界槽位要明确报错，而不是静默回退到 slot 0');
  assert.ok(
    src.includes('order by (select count(*) from claims c where c.doc_id = d.id) desc'),
    '必须优先取 claims 最多的那条（按"最新"挑会选到 claims=0 的空壳）',
  );
});

test('前端：拦住之后必须给下一步（不能被拦住却无路可走）', () => {
  // 只拦住不给入口，比允许上传更糟：用户什么都点不了。
  const src = fs.readFileSync('app/upload/page.tsx', 'utf8');
  assert.ok(src.includes('/api/demo'), '前端要取内置样例');
  assert.ok(src.includes('用内置样例开始'), '必须有一键进入内置样例的入口');
});

test('health：必须暴露 mock 标记（前端置灰的依据是服务端事实）', () => {
  const src = fs.readFileSync('app/api/health/route.ts', 'utf8');
  assert.ok(src.includes('getMode'), 'health 必须用统一判定出口（运行期可切换）');
  assert.ok(/mock:\s*mode === 'mock'/.test(src), 'health 返回体要带 mock 字段');
  assert.ok(/mode,/.test(src), 'health 还要直接返回 mode，供切换控件读当前档位');
});

test('/api/demo：只在演示模式提供，且不回用户自己的材料', () => {
  const src = fs.readFileSync('app/api/demo/route.ts', 'utf8');
  assert.ok(src.includes('isMockMode()'), '非演示模式必须不提供');
  assert.ok(src.includes('E_NOT_MOCK'), '非演示模式要明确 404/错误');
  // 必须按内置样例名筛，不能随便返回一份 documents
  assert.ok(/d\.name\s*=\s*\?/.test(src) || src.includes('names[0]'), '必须按内置样例名筛');
  assert.ok(src.includes('claims'), '必须只要已抽过 claims 的（否则用户还会撞 E_NO_CLAIMS）');
});

test('占位：确保 os 模块引用被用上（本测试文件自包含）', () => {
  assert.equal(typeof os.tmpdir(), 'string');
});
