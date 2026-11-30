// 只读探针：造最小 window/document 跑 client/client.js，验证 composer.dock 注册链。
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = readFileSync(path.join(ROOT, 'client', 'client.js'), 'utf8');
const styles = [];
let loaded = null;

globalThis.document = {
  head: { appendChild: (el) => styles.push(el) },
  getElementById: () => null,
  createElement: () => ({ id: '', textContent: '' }),
};
globalThis.window = { __ModuleLoader__: { load: (entry) => { loaded = entry; } } };
new Function(src)();
console.log('[1] 模块 id =', loaded?.id);
console.log('[2] factory 类型 =', typeof loaded?.factory);

const reactStub = { createElement: (...a) => ({ a }), useState: (i) => [i, () => {}], useEffect: () => {} };
const requireStub = (n) => { if (n === 'react') return reactStub; throw new Error('unexpected require: ' + n); };
const exp = loaded.factory(requireStub);
console.log('[3] exports keys =', Object.keys(exp));
console.log('[4] inject =', JSON.stringify(exp.inject));

const regs = [];
const ctx = {
  locale: null,
  slots: {
    inject: (name, fn) => { regs.push({ kind: 'inject', name }); return fn(); },
    register: (opts, comp) => { regs.push({ kind: 'register', name: opts.name, id: opts.id, order: opts.order, comp: typeof comp }); return () => {}; },
  },
  effect: (fn, label) => { regs.push({ kind: 'effect', label }); return fn(); },
};
exp.apply(ctx);
console.log('[5] 注册轨迹 =', JSON.stringify(regs.map(r => r.kind + ':' + (r.name || r.label) + (r.id ? '/' + r.id + '/order=' + r.order : ''))));
console.log('[6] 样式注入次数 =', styles.length);

let threw = null;
try { exp.apply({ effect: () => {}, locale: null }); } catch (e) { threw = String(e && e.message); }
console.log('[7] 宿主缺 slots 时抛错 =', threw);
