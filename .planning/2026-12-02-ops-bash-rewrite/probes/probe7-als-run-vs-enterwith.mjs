/**
 * 探针 7：enterWith vs run —— 谁会在批处理循环体里留下残留 store？
 * 这决定 lead 的 ALS 方案是否安全。复刻 batch.js 的 fillPool 结构。
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { Context } from './fixture/node_modules/@deepseek-ai/cordis/lib/index.js';

const out = [];
const log = (...a) => out.push(a.join(' '));

async function scenario(mode) {
  const als = new AsyncLocalStorage();
  const root = new Context();
  const ctx = root.extend({});
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (mode === 'enterWith') { als.enterWith({ sessionId: exec.session }); return next(); }
    return als.run({ sessionId: exec.session }, () => next());
  });

  async function prepare(exec) {
    await ctx.waterfall(exec, 'tools/pre-execute', exec, () => Promise.resolve({ kind: 'allow' }));
    return { exec };
  }
  async function dispatch(exec) {
    await new Promise((r) => setTimeout(r, 3));
    return als.getStore()?.sessionId ?? null;
  }

  const calls = ['A', 'B', 'C'].map((s) => ({ name: 'ops_bash', session: s }));
  const results = [];
  const atPool = [];
  const inFlight = new Map();
  let next = 0;
  const startCall = async (i) => {
    const prepared = await prepare(calls[i]);
    const p = dispatch(prepared.exec).then((seen) => { results[i] = seen; return i; });
    inFlight.set(i, p);
  };
  const fillPool = async () => {
    while (next < calls.length && inFlight.size < 2) {
      await startCall(next);
      atPool.push({ after: next, store: als.getStore()?.sessionId ?? null });
      next++;
      if (inFlight.size >= 2) { const s = await Promise.race(inFlight.values()); inFlight.delete(s); }
    }
  };
  await fillPool();
  while (inFlight.size > 0) { const s = await Promise.race(inFlight.values()); inFlight.delete(s); }

  // 批处理结束后，一个「与工具无关」的调用会读到什么
  await new Promise((r) => setTimeout(r, 5));
  const afterAll = als.getStore()?.sessionId ?? null;

  log('--- ' + mode + ' ---');
  log('  dispatch 结果 : ' + JSON.stringify(results) + ' 正确=' + results.every((s, i) => s === calls[i].session));
  log('  fillPool 残留 : ' + JSON.stringify(atPool));
  log('  批处理后残留  : ' + JSON.stringify(afterAll) + (afterAll === null ? '  (干净)' : '  ← 污染：无关代码会读到这个会话'));
  return { correct: results.every((s, i) => s === calls[i].session), afterAll, atPool };
}

const a = await scenario('enterWith');
const b = await scenario('run');
log('');
log('SUMMARY enterWith: 正确=' + a.correct + ' 批处理后残留=' + JSON.stringify(a.afterAll));
log('SUMMARY run      : 正确=' + b.correct + ' 批处理后残留=' + JSON.stringify(b.afterAll));
console.log(out.join('\n'));
