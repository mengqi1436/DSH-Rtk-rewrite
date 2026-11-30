/**
 * 探针 9：插件能不能**不 import @deepseek-ai/cordis** 就拿到服务真身？
 * cordis 的 symbols 全部是 Symbol.for(...) 全局注册符号（pkgs/cordis/src/utils.ts:52-72），
 * 所以插件可以直接用 Symbol.for('cordis.original') 读到 proxy 背后的真身。
 * 这一点决定插件是否需要新增对 cordis 的依赖。
 */
import { Context, Service, symbols } from './fixture/node_modules/@deepseek-ai/cordis/lib/index.js';

const out = [];
const log = (...a) => out.push(a.join(' '));

// 插件侧：只用全局 Symbol，不 import cordis
const ORIGINAL = Symbol.for('cordis.original');
const TRACKER = Symbol.for('cordis.tracker');

class FakeSubprocess extends Service {
  constructor(ctx) { super(ctx, 'subprocess'); }
  spawn() { return {}; }
}
const root = new Context();
const child = root.extend({});
const real = new FakeSubprocess(child);
const proxy = child.get('subprocess');

log('symbols.original === Symbol.for :', symbols.original === ORIGINAL);
log('symbols.tracker  === Symbol.for :', symbols.tracker === TRACKER);
log('proxy[Symbol.for(original)] === real :', proxy[ORIGINAL] === real);
log('real[Symbol.for(tracker)] 存在      :', real[TRACKER] !== undefined);

// 用全局 symbol patch，能否生效
let hits = 0;
const orig = real.spawn.bind(real);
const wrapper = function (spec) { hits += 1; return orig(spec); };
proxy.spawn = wrapper;
log('patch 后 real.spawn === wrapper     :', real.spawn === wrapper);
proxy.spawn({});
log('经 proxy 调用命中 wrapper           :', hits === 1);

// 幂等标记也用全局 symbol
const MARK = Symbol.for('dsh-rtk.spawn-patched');
proxy[MARK] = wrapper;
log('标记可被后续 apply 读到            :', real[MARK] === wrapper);

console.log(out.join('\n'));
