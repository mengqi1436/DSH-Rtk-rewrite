/**
 * 探针 1：在真 cordis Context 上验证「patch 服务实例方法」是否可行。
 *
 * 验证四点：
 *  P1a  ctx.get('subprocess') 返回的是 traceable proxy，不是原始实例；
 *  P1b  往 proxy 上赋值会不会落到原始实例（后续 ctx.get 读得到）；
 *  P1c  patch 后原方法（保存的引用）仍可用；
 *  P1d  通过 ctx.get('subprocess').spawn(...) 能调到包装函数；
 *  P1e  Service[symbols.extend] / 重新 provide 之类的替代路线是否更干净。
 *
 * 用法：node probe1-patch-service.mjs
 * 夹具：fixture/node_modules/@deepseek-ai/{cordis,cosmokit}
 */
import { Context, Service, symbols } from './fixture/node_modules/@deepseek-ai/cordis/lib/index.js';

const out = [];
const log = (...a) => { out.push(a.join(' ')); };

// —— 一个最小的 subprocess 服务，形状与 dsh-subprocess-local 一致 ——
class FakeSubprocess extends Service {
  constructor(ctx) {
    super(ctx, 'subprocess');
    this.calls = [];
  }
  spawn(spec) {
    this.calls.push(spec);
    return {
      // SubprocessHandle 的关键形状：collected / done / terminate / waitForExit
      stdin: undefined, stdout: undefined, stderr: undefined, control: undefined,
      collected: { stdout: { readFrom: () => ({ text: 'ok', nextOffset: 2, lossy: false }) } },
      done: Promise.resolve({ exitCode: 0, signal: null }),
      terminate() {},
      waitForExit: async () => true,
    };
  }
}

const root = new Context();
const child = root.extend({});
const svc = new FakeSubprocess(child);

// P1a：ctx.get 返回的是什么？
const viaGet = child.get('subprocess');
log('P1a viaGet === svc        :', viaGet === svc);
log('P1a viaGet.constructor    :', viaGet?.constructor?.name);
log('P1a own symbol original   :', Object.hasOwn(viaGet, symbols.original));
const originalTarget = viaGet[symbols.original];
log('P1a symbols.original===svc:', originalTarget === svc);
log('P1a proto chain            :', Object.getPrototypeOf(viaGet) === svc ? 'prototype===svc' : typeof Object.getPrototypeOf(viaGet));

// P1b：往 proxy 上赋值，落到哪？
let patchedCalled = 0;
const originalSpawn = svc.spawn.bind(svc);
const wrapper = function (spec) {
  patchedCalled += 1;
  const s = { ...spec, argv: [...spec.argv] };
  if (s.argv[1] === '-c' && s.argv.length >= 3) s.argv[2] = 'RTK:' + s.argv[2];
  return originalSpawn(s);
};
viaGet.spawn = wrapper;
log('P1b svc own spawn?         :', Object.hasOwn(svc, 'spawn'));
log('P1b svc.spawn === wrapper  :', svc.spawn === wrapper);
log('P1b viaGet.spawn === wrapper:', child.get('subprocess').spawn === wrapper);

// P1c：原方法仍可用？
log('P1c originalSpawn works    :', (() => { try { const h = originalSpawn({ argv: ['bash', '-c', 'echo hi'], cwd: '.', stdio: {}, graceMs: 1 }); return h && typeof h.done?.then === 'function'; } catch (e) { return 'ERR ' + e.message; } })());

// P1d：通过 ctx.get 调到包装
const h = child.get('subprocess').spawn({ argv: ['/bin/bash', '-c', 'git status'], cwd: '/tmp', stdio: {}, graceMs: 100 });
log('P1d patchedCalled          :', patchedCalled);
log('P1d argv seen by original  :', JSON.stringify(svc.calls.at(-1)?.argv));
log('P1d handle shape           :', ['collected', 'done', 'terminate', 'waitForExit'].every(k => k in h));

// P1e：patch 后再次 get 是否还是同一包装（幂等性检查手段）
log('P1e second get same fn     :', child.get('subprocess').spawn === wrapper);
// 卸载还原
svc.spawn = originalSpawn;
log('P1e restored               :', child.get('subprocess').spawn !== wrapper && typeof child.get('subprocess').spawn === 'function');

console.log(out.join('\n'));
