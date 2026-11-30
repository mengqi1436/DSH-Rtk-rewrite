/**
 * 探针 13：包装点的生命周期 —— 何时能拿到 ctx.subprocess、卸载时能否还原、重复 apply 是否幂等。
 * 复刻 stats-plugin.js 的 {inject, apply} 形态。
 */
import { Context, Service, symbols } from './fixture/node_modules/@deepseek-ai/cordis/lib/index.js';

const out = [];
const log = (...a) => out.push(a.join(' '));
const ORIGINAL = Symbol.for('cordis.original');
const MARK = Symbol.for('dsh-rtk.spawn-patched');

class FakeSubprocess extends Service {
  constructor(ctx) { super(ctx, 'subprocess'); this.n = 0; }
  spawn() { this.n += 1; return { collected: {}, done: Promise.resolve({ exitCode: 0, signal: null }), terminate() {}, waitForExit: async () => true }; }
}

const root = new Context();

// —— 被测插件（复刻 stats-plugin 的 apply 结构）——
let patchCount = 0;
function applyPatchPlugin(ctx) {
  ctx.inject(['subprocess'], (subCtx) => {
    subCtx.effect(() => {
      const real = subCtx.get('subprocess')[ORIGINAL] ?? subCtx.get('subprocess');
      if (real[MARK] !== undefined) { log('  [plugin] 已 patch 过，跳过（幂等）'); return () => {}; }
      const original = real.spawn.bind(real);
      const wrapper = function (spec) { patchCount += 1; return original(spec); };
      real.spawn = wrapper;
      real[MARK] = wrapper;
      log('  [plugin] patched');
      return () => {                     // ← disposer：卸载时还原
        real.spawn = original;
        delete real[MARK];
        log('  [plugin] restored');
      };
    }, 'rtk-spawn-rewrite');
  });
}

log('步骤 1：插件先加载（此时 subprocess 还没挂载）');
const pluginCtx = root.extend({});
applyPatchPlugin(pluginCtx);
log('  ctx.get(subprocess) = ' + String(pluginCtx.get('subprocess')));

log('步骤 2：稍后 subprocess 挂载');
const subCtx = root.extend({});
const real = new FakeSubprocess(subCtx);
await new Promise((r) => setTimeout(r, 5));
log('  patch 生效? ' + (real.spawn[MARK] !== undefined || real[MARK] !== undefined));
pluginCtx.get('subprocess').spawn({ argv: ['bash', '-c', 'ls'] });
log('  wrapper 命中次数 = ' + patchCount);

log('步骤 3：重复 apply 是否幂等');
applyPatchPlugin(pluginCtx);
await new Promise((r) => setTimeout(r, 5));
pluginCtx.get('subprocess').spawn({ argv: ['bash', '-c', 'ls'] });
log('  命中次数 = ' + patchCount + '（幂等则应为 2，不是 4）');

log('步骤 4：插件卸载 → 还原');
pluginCtx.fiber?.dispose?.();
await new Promise((r) => setTimeout(r, 10));
const stillWrapped = real[MARK] !== undefined;
log('  仍被 patch? ' + stillWrapped);

log('');
log('SUMMARY 延迟挂载可 patch=' + (patchCount >= 1) + ' 幂等=' + (patchCount === 2) + ' 可还原=' + (!stillWrapped));
console.log(out.join('\n'));
