/**
 * 探针 2：AsyncLocalStorage 在「真 cordis Context + 真 waterfall 形状 + 并发调度」下能否
 * 把 pre-execute 的会话 id 带到工具 body（spawn 点）。
 *
 * 复刻的是 dsh-tools/lib/pipeline.js 的真实调用形状：
 *   prepare() { await ctx.waterfall(carrier, 'tools/pre-execute', exec, () => ({kind:'allow'})); return {kind:'dispatch', exec} }
 *   dispatch(exec) { return tool.execute(args, exec) }      ← 两次独立 await，中间有调度器
 * 以及 dsh-tools/lib/batch.js 的滚动并发：多个 startCall 并发，各自 prepare → dispatch。
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { Context } from './fixture/node_modules/@deepseek-ai/cordis/lib/index.js';

const out = [];
const log = (...a) => out.push(a.join(' '));

const als = new AsyncLocalStorage();

// —— 复刻 pipeline 的两段式 ——
async function prepare(ctx, exec) {
  const gate = await ctx.waterfall(exec, 'tools/pre-execute', exec, () => Promise.resolve({ kind: 'allow' }));
  return { kind: 'dispatch', exec, gate };
}
async function dispatch(exec, tool) {
  return tool.execute(exec);
}

// —— 被测工具：body 里 await 之后再读 ALS，模拟 dsh-ops 的异步 prepareArgv ——
function makeTool(name) {
  return {
    async execute(exec) {
      await new Promise((r) => setTimeout(r, Math.random() * 12));
      const seen1 = als.getStore();
      await new Promise((r) => setTimeout(r, Math.random() * 12));
      const seen2 = als.getStore();
      return { tool: name, execSession: exec.session, seen1: seen1?.sessionId ?? null, seen2: seen2?.sessionId ?? null };
    },
  };
}

const root = new Context();
const listeners = [];
function install(mode) {
  const ctx = root.extend({});
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (mode === 'enterWith') als.enterWith({ sessionId: exec.session });
    else if (mode === 'run') return als.run({ sessionId: exec.session }, () => next());
    return next();
  });
  return ctx;
}

async function scenario(mode, label) {
  const ctx = install(mode);
  const tool = makeTool(label);
  // 并发 4 个调用，模拟 batch 的滚动池
  const results = await Promise.all([1, 2, 3, 4].map(async (n) => {
    const exec = { name: 'ops_bash', session: 'S' + n, args: { command: 'git status #' + n } };
    const prep = await prepare(ctx, exec);
    return dispatch(prep.exec, tool);
  }));
  log('--- ' + mode + ' (' + label + ') ---');
  for (const r of results) {
    const ok1 = r.seen1 === r.execSession;
    const ok2 = r.seen2 === r.execSession;
    log(`  exec=${r.execSession} seen1=${r.seen1} seen2=${r.seen2} ${ok1 && ok2 ? 'OK' : 'MISMATCH'}`);
  }
  const allOk = results.every((r) => r.seen1 === r.execSession && r.seen2 === r.execSession);
  log('  verdict: ' + (allOk ? 'ALL OK' : 'CROSS-TALK'));
  return allOk;
}

// 串行场景：单调用，确认基线
async function serial(mode) {
  const ctx = install(mode);
  const tool = makeTool('serial');
  const exec = { name: 'ops_bash', session: 'SX', args: {} };
  const prep = await prepare(ctx, exec);
  const r = await dispatch(prep.exec, tool);
  log('--- ' + mode + ' (serial) --- seen1=' + r.seen1 + ' seen2=' + r.seen2 + ' expect=SX ' + (r.seen1 === 'SX' && r.seen2 === 'SX' ? 'OK' : 'MISMATCH'));
  return r.seen1 === 'SX' && r.seen2 === 'SX';
}

const r1 = await serial('enterWith');
const r2 = await scenario('enterWith', 'concurrent');
const r3 = await serial('run');
const r4 = await scenario('run', 'concurrent');

log('');
log('SUMMARY enterWith serial=' + r1 + ' concurrent=' + r2 + ' | run serial=' + r3 + ' concurrent=' + r4);
console.log(out.join('\n'));
