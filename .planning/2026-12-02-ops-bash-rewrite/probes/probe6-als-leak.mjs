/**
 * 探针 6：ALS **污染**验证 —— 复刻 dsh-tools/lib/batch.js 的真实调度结构
 * （fillPool 循环 await startCall；startCall 内 await pipeline.prepare 再 pipeline.dispatch），
 * 检查 listener 里的 als.enterWith 会不会把上一次调用的会话泄漏给下一次/其它无关代码。
 *
 * 这是 lead 方案的关键风险点：enterWith 修改的是"当前 async 执行上下文"，
 * 而 prepare 与 dispatch 共享 startCall 这一条 await 链。
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { Context } from './fixture/node_modules/@deepseek-ai/cordis/lib/index.js';

const out = [];
const log = (...a) => out.push(a.join(' '));
const als = new AsyncLocalStorage();

const root = new Context();
const ctx = root.extend({});
ctx.on('tools/pre-execute', async (exec, next) => {
  als.enterWith({ sessionId: exec.session });
  return next();
});

// —— 复刻 pipeline ——
async function prepare(exec) {
  await ctx.waterfall(exec, 'tools/pre-execute', exec, () => Promise.resolve({ kind: 'allow' }));
  return { kind: 'dispatch', exec };
}
async function dispatch(exec) {
  // 工具 body：await 之后读 ALS（模拟 dsh-ops 的 prepareArgv / confine）
  await new Promise((r) => setTimeout(r, 3));
  return als.getStore()?.sessionId ?? null;
}

// —— 复刻 batch.js 的 fillPool + startCall ——
const leakedAtPool = [];
async function runBatch(calls, maxParallel) {
  const results = [];
  const inFlight = new Map();
  let nextToStart = 0;
  const startCall = async (index) => {
    const prepared = await prepare(calls[index]);
    const p = dispatch(prepared.exec).then((seen) => { results[index] = seen; return index; });
    inFlight.set(index, p);
    // 关键观测：startCall 结束前再读一次 ALS，此时应仍是本次调用
    return index;
  };
  const fillPool = async () => {
    while (nextToStart < calls.length && inFlight.size < maxParallel) {
      await startCall(nextToStart);
      // 关键观测：回到 fillPool 后（下一次迭代前）ALS 里是什么？
      leakedAtPool.push({ after: nextToStart, store: als.getStore()?.sessionId ?? null });
      nextToStart++;
      // 模拟 commitReady：池满时等一个完成
      if (inFlight.size >= maxParallel) {
        const settled = await Promise.race(inFlight.values());
        inFlight.delete(settled);
      }
    }
  };
  await fillPool();
  while (inFlight.size > 0) {
    const settled = await Promise.race(inFlight.values());
    inFlight.delete(settled);
  }
  return results;
}

const calls = [
  { name: 'ops_bash', session: 'A', args: {} },
  { name: 'ops_bash', session: 'B', args: {} },
  { name: 'ops_bash', session: 'C', args: {} },
  { name: 'ops_bash', session: 'D', args: {} },
];

// 场景 1：串行（maxParallel=1）
leakedAtPool.length = 0;
const serial = await runBatch(calls, 1);
log('串行 dispatch 看到: ' + JSON.stringify(serial) + ' 期望 ' + JSON.stringify(calls.map(c => c.session)));
log('串行 正确: ' + serial.every((s, i) => s === calls[i].session));

// 场景 2：并发（maxParallel=2）
leakedAtPool.length = 0;
const conc = await runBatch(calls, 2);
log('并发 dispatch 看到: ' + JSON.stringify(conc) + ' 期望 ' + JSON.stringify(calls.map(c => c.session)));
log('并发 正确: ' + conc.every((s, i) => s === calls[i].session));

// 场景 3：fillPool 回到循环体后 ALS 是什么（泄漏观测）
log('fillPool 返回后观测: ' + JSON.stringify(leakedAtPool));

// 场景 4：完全无关的后续代码还能不能读到 store（跨任务污染）
await new Promise((r) => setTimeout(r, 10));
log('批处理结束后全局 ALS store: ' + JSON.stringify(als.getStore() ?? null));

// 场景 5：非工具路径（比如 dsh-ops 自己的 provision）在批处理期间被调用会读到什么
const probeStore = als.getStore()?.sessionId ?? null;
log('同步读取（批处理结束后）: ' + JSON.stringify(probeStore));

console.log(out.join('\n'));
