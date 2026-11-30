/**
 * 探针 16：两种改写时机的对比
 *   方案 S（同步）：包装 spawn 里 execFileSync('rtk', ...) —— 简单，但每命令阻塞主进程 ~60ms
 *   方案 A（异步预改写）：pre-execute 里 await rtk rewrite，结果塞进 ALS；spawn 时同步取
 *
 * 关键问题：ALS 的 store 能不能在 pre-execute 里被**改写**（而不只是设置），
 * 让 spawn 读到「本次调用的改写结果」？
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { Context } from './fixture/node_modules/@deepseek-ai/cordis/lib/index.js';

const out = [];
const log = (...a) => out.push(a.join(' '));
const als = new AsyncLocalStorage();

function rtkRewrite(command) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    execFile('rtk', ['rewrite', '--', command], { timeout: 5000, windowsHide: true }, (err, stdout) => {
      const text = String(stdout || '').trim();
      const ms = performance.now() - t0;
      if (!err) return resolve({ rewritten: text || null, ms });
      if (Number(err.code) === 3 && text) return resolve({ rewritten: text, ms });
      resolve({ rewritten: null, ms });
    });
  });
}

const root = new Context();
const ctx = root.extend({});

// pre-execute：异步改写 + 把结果写进本次调用的 store
const eventLoopLag = [];
let lagProbe;
function startLagProbe() {
  let last = performance.now();
  lagProbe = setInterval(() => {
    const now = performance.now();
    eventLoopLag.push(+(now - last - 10).toFixed(1));
    last = now;
  }, 10);
  lagProbe.unref?.();
}

ctx.on('tools/pre-execute', async (exec, next) => {
  const store = { sessionId: exec.session, command: exec.args?.command, rewritten: null, ms: 0 };
  als.enterWith(store);                        // ← 先设 store
  if (exec.name === 'ops_bash' && typeof exec.args?.command === 'string' && exec.args.command !== '') {
    const r = await rtkRewrite(exec.args.command);   // ← 异步，不阻塞事件循环
    store.rewritten = r.rewritten;                    // ← 改 store 里的字段（同一对象）
    store.ms = r.ms;
  }
  return next();
});

// 工具 body：同步读 store
function body(exec) {
  const store = als.getStore();
  return { session: store?.sessionId ?? null, rewritten: store?.rewritten ?? null, ms: store?.ms ?? 0 };
}

async function prepare(exec) {
  await ctx.waterfall(exec, 'tools/pre-execute', exec, () => Promise.resolve({ kind: 'allow' }));
  return exec;
}

startLagProbe();
const t0 = performance.now();
const results = [];
for (const [i, cmd] of ['git status', 'ls -la', 'git diff', 'zzz-none'].entries()) {
  const exec = { name: 'ops_bash', session: 'S' + i, args: { command: cmd } };
  await prepare(exec);
  results.push({ cmd, ...body(exec) });
}
const total = performance.now() - t0;
clearInterval(lagProbe);

log('=== 方案 A：pre-execute 异步改写 + ALS 传递 ===');
for (const r of results) log('  ' + r.cmd.padEnd(12) + ' session=' + r.session + ' rewritten=' + JSON.stringify(r.rewritten) + ' (' + r.ms.toFixed(1) + 'ms)');
log('  总耗时（4 条串行）: ' + total.toFixed(1) + 'ms');
log('  事件循环最大延迟  : ' + Math.max(0, ...eventLoopLag) + 'ms  （采样 ' + eventLoopLag.length + ' 次）');
log('');
log('=== 对照：同步阻塞写法的事件循环延迟 ===');
const lag2 = [];
let last2 = performance.now();
const probe2 = setInterval(() => { const now = performance.now(); lag2.push(+(now - last2 - 10).toFixed(1)); last2 = now; }, 10);
probe2.unref?.();
const { execFileSync } = await import('node:child_process');
for (const cmd of ['git status', 'ls -la', 'git diff', 'zzz-none']) {
  try { execFileSync('rtk', ['rewrite', '--', cmd], { timeout: 5000, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch (e) { const s = String(e?.stdout || '').trim(); if (Number(e?.status) === 3 && s) { /* 改写成功 */ } }
  await new Promise((r) => setTimeout(r, 5));
}
clearInterval(probe2);
log('  事件循环最大延迟  : ' + Math.max(0, ...lag2) + 'ms  （采样 ' + lag2.length + ' 次）');
log('');
log('断言：');
log('  A 方案改写结果被 spawn 读到 : ' + results.filter(r => r.rewritten !== null).length + '/4 条命中改写');
log('  A 方案事件循环未被阻塞      : ' + (Math.max(0, ...eventLoopLag) < 60));
log('  S 方案事件循环被阻塞        : ' + (Math.max(0, ...lag2) >= 40));
console.log(out.join('\n'));
