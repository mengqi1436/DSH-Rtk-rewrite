/**
 * 探针 4：dsh-ops 的真实取用形状 —— publish.js:82 把 ctx.get('subprocess') 的
 * **proxy 缓存**后交给 bashToolDefinition，之后每次调用都是 proxy.spawn(...)。
 * 验证：先缓存 proxy，再 patch 原始实例，缓存的那份是否走到包装函数。
 *
 * 同时验证幂等标记与还原（用 Symbol.for 打在真身上）。
 */
import { Context, Service, symbols } from './fixture/node_modules/@deepseek-ai/cordis/lib/index.js';

const out = [];
const log = (...a) => out.push(a.join(' '));
const PATCHED = Symbol.for('dsh-rtk.spawn-patched');

class FakeSubprocess extends Service {
  constructor(ctx) { super(ctx, 'subprocess'); this.calls = []; }
  spawn(spec) { this.calls.push(spec); return { collected: {}, done: Promise.resolve({ exitCode: 0, signal: null }), terminate() {}, waitForExit: async () => true }; }
}

const root = new Context();
const child = root.extend({});
const real = new FakeSubprocess(child);

// 复刻 publish.js:82：定义时缓存 proxy
const cachedProxy = child.get('subprocess');
log('P0 cachedProxy === real      :', cachedProxy === real);
log('P0 symbols.original === real :', cachedProxy[symbols.original] === real);

// patch：对 cachedProxy 赋值（cordis set handler 转发到真身）
const originalSpawn = real.spawn.bind(real);
let hits = 0;
const wrapper = function (spec) {
  hits += 1;
  return originalSpawn(spec);
};
cachedProxy.spawn = wrapper;
cachedProxy[PATCHED] = wrapper;   // 幂等标记（symbol 属性直接落真身）

log('P1 real.spawn === wrapper    :', real.spawn === wrapper);
log('P1 cachedProxy[PATCHED] ok   :', cachedProxy[PATCHED] === wrapper);
log('P1 real[PATCHED] ok          :', real[PATCHED] === wrapper);

// 关键：用**缓存的 proxy** 调用（这就是 dsh-ops 的实际调用方式）
const h = cachedProxy.spawn({ argv: ['bash', '-c', 'git status'], cwd: '/x', stdio: {}, graceMs: 1 });
log('P2 cached proxy -> wrapper   :', hits === 1);
log('P2 recorded argv             :', JSON.stringify(real.calls.at(-1)?.argv));
log('P2 handle shape              :', typeof h.done?.then === 'function');

// 另一个 ctx（dsh-ops session-shells.js:302 每次 reconcile 现取）也走到 wrapper
const child2 = root.extend({});
const fresh = child2.get('subprocess');
fresh.spawn({ argv: ['bash', '-c', 'ls'], cwd: '/x', stdio: {}, graceMs: 1 });
log('P3 fresh get -> wrapper      :', hits === 2);

// 幂等：第二次 apply 检测到标记就跳过
const alreadyPatched = real[PATCHED] !== undefined;
log('P4 idempotent detection      :', alreadyPatched);

// 还原
real.spawn = originalSpawn;
delete real[PATCHED];
log('P5 restored                  :', real.spawn !== wrapper && real[PATCHED] === undefined);

console.log(out.join('\n'));
