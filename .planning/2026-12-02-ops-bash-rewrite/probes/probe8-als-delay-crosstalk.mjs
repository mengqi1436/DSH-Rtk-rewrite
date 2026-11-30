/**
 * 探针 8：ALS 串号风险 —— 命令 A 的 spawn 被延后到命令 B 的 pre-execute 之后。
 * 这是 dsh-ops 后台 job（jobs.js:33 Promise.resolve().then）+ 真并发下的真实形态。
 * 用 enterWith 与 run 两种方案分别测。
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

  // 工具 body：先把 spawn 推迟到「别的调用的 pre-execute 之后」再读 store
  const pending = [];
  async function bodyA(exec) {
    await new Promise((r) => pending.push(r));   // 挂起，等外部放行
    return als.getStore()?.sessionId ?? null;
  }

  const callA = { name: 'ops_bash', session: 'SESSION-A' };
  const callB = { name: 'ops_bash', session: 'SESSION-B' };

  const prepA = await prepare(callA);
  const pA = bodyA(prepA.exec);                 // A 的 body 已启动但挂起在 spawn 前
  const prepB = await prepare(callB);           // B 的 pre-execute 在 A 的 spawn 之前跑了
  const storeAtB = als.getStore()?.sessionId ?? null;

  for (const release of pending) release();     // 现在放行 A 的 spawn
  const seenByA = await pA;

  log('--- ' + mode + ' ---');
  log('  B pre-execute 后 store : ' + JSON.stringify(storeAtB));
  log('  A 的 spawn 读到        : ' + JSON.stringify(seenByA) + '  期望 SESSION-A');
  log('  串号?                  : ' + (seenByA !== 'SESSION-A' ? 'YES ← 会把 A 的命令记到 ' + seenByA : 'no'));
  return seenByA === 'SESSION-A';
}

const a = await scenario('enterWith');
const b = await scenario('run');
log('');
log('SUMMARY enterWith 不串号=' + a + ' | run 不串号=' + b);
console.log(out.join('\n'));
