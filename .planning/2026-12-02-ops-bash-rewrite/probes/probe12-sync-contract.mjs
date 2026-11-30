/**
 * 探针 12：包装 spawn 的三条硬契约
 *  C1 spawn 必须**同步**返回 SubprocessHandle —— 异步包装会让 dsh-ops 拿到 Promise，
 *     随后 handle.done / handle.collected 全是 undefined。
 *  C2 原实现的**同步 throw** 必须原样透传（seam 契约：pre-aborted / argv / cwd / env / grace 非法
 *     都在返回 handle 前同步抛），dsh-ops 靠 catch 做 formatBashSpawnError 分类。
 *  C3 包装层自己的任何异常都不能改变执行路径 —— 必须降级为「原样 spawn」。
 */
const out = [];
const log = (...a) => out.push(a.join(' '));

// 复刻 dsh-ops execution.js:142-156 的消费方式
function consumeLikeDshOps(subprocess, spec) {
  try {
    const handle = subprocess.spawn(spec);          // 同步取 handle
    return {
      gotThenable: typeof handle?.then === 'function',
      hasDone: typeof handle?.done?.then === 'function',
      hasCollected: handle?.collected !== undefined,
      error: null,
    };
  } catch (error) {
    return { gotThenable: false, hasDone: false, hasCollected: false, error: error?.message ?? String(error) };
  }
}

const baseSpec = { argv: ['/usr/bin/bash', '-c', 'git status'], cwd: '/tmp',
  stdio: { stdin: { data: '' }, stdout: { maxBytes: 64000, spill: { maxBytes: 1 } }, stderr: { maxBytes: 64000, spill: { maxBytes: 1 } } },
  graceMs: 500, env: { DSH_SHELL: '1', DSH_SESSION_ID: 'S1' } };

function makeReal() {
  return {
    spawn(spec) {
      if (!Array.isArray(spec.argv) || spec.argv.length === 0) throw new TypeError('invalid argv');
      if (spec.signal?.aborted) throw new Error('pre-aborted');
      return {
        collected: { stdout: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) }, stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) } },
        done: Promise.resolve({ exitCode: 0, signal: null }),
        terminate() {}, waitForExit: async () => true,
      };
    },
  };
}

// ── C1 基线：不包装 ──
const real = makeReal();
log('C1 未包装        : ' + JSON.stringify(consumeLikeDshOps(real, baseSpec)));

// ── C1 反例：async 包装 ──
const asyncWrapped = { spawn: async (spec) => real.spawn(spec) };
log('C1 async 包装    : ' + JSON.stringify(consumeLikeDshOps(asyncWrapped, baseSpec)) + '   ← Promise 不是 handle');

// ── C1 正例：同步包装 ──
const syncWrapped = { spawn: (spec) => { const s = { ...spec, argv: [spec.argv[0], spec.argv[1], 'rtk ' + spec.argv[2]] }; return real.spawn(s); } };
log('C1 同步包装      : ' + JSON.stringify(consumeLikeDshOps(syncWrapped, baseSpec)));

// ── C2 throw 透传 ──
const badSpec = { ...baseSpec, argv: [] };
log('C2 未包装 throw  : ' + JSON.stringify(consumeLikeDshOps(real, badSpec)));
const swallow = { spawn: (spec) => { try { return real.spawn(spec); } catch { return { collected: {}, done: Promise.resolve({ exitCode: 1, signal: null }), terminate() {}, waitForExit: async () => true }; } } };
log('C2 吞掉 throw    : ' + JSON.stringify(consumeLikeDshOps(swallow, badSpec)) + '   ← 错误分类被抹掉');
const passthru = { spawn: (spec) => { const s = spec; return real.spawn(s); } };
log('C2 原样透传      : ' + JSON.stringify(consumeLikeDshOps(passthru, badSpec)));

// ── C3 包装层内部异常 → 降级 ──
function safeWrapper(inner, rewrite) {
  return {
    spawn(spec) {
      let next = spec;
      try {
        const r = rewrite(spec);                 // 改写可能抛（rtk 崩溃等）
        if (r && typeof r === 'object') next = r;
      } catch { /* 降级：原样 */ }
      return inner.spawn(next);
    },
  };
}
const boom = safeWrapper(real, () => { throw new Error('rtk exploded'); });
log('C3 改写抛异常降级: ' + JSON.stringify(consumeLikeDshOps(boom, baseSpec)));

console.log(out.join('\n'));
