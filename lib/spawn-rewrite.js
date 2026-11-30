/**
 * ops_bash 改写桥 —— 包装 `ctx.subprocess.spawn`，让 dsh-ops 发布的 `ops_bash`
 * 工具执行的命令也走 `rtk rewrite`。
 *
 * ## 为什么包装这里
 *
 * `dsh-ops` 的 bash 执行器（`dsh-ops/lib/shells/execution.js:142`）直接调
 * `subprocess.spawn({ argv: [...], cwd, stdio, env, ... })`，不经过 `ctx.shell`，
 * 所以 rtk-pwsh-shell / rtk-bash-shell 的改写完全覆盖不到它。而 `bashPath` 只接受
 * Niubash/MSYS 可执行文件（`dsh-ops/lib/shells/resolve.js:170`），塞不进包装脚本。
 * 唯一不碰第三方文件的切入点就是进程级单例的 subprocess 服务本身。
 *
 * ## 三条硬契约（违反任何一条都会直接打断 ops_bash）
 *
 * 1. **spawn 必须同步返回 handle**：dsh-ops 拿返回值读 `done`/`collected`，
 *    async 包装会让它拿到 Promise。所以改写用 `execFileSync`（同步阻塞），
 *    包装函数本身是普通函数。
 * 2. **原实现的同步 throw 必须原样透传**：dsh-ops 用它做 `formatBashSpawnError`
 *    分类（ENOENT / EXECUTOR_UNAVAILABLE 等）。try/catch 只包改写逻辑，
 *    `original.call(target, spec)` 的 throw 原样往外抛。
 * 3. **包装层自身异常必须降级为原样 spawn**：统计/改写失败绝不能让命令跑不了。
 *
 * ## 判据（T1 probe14 四场景 4/4 验证）
 *
 * 必须从 argv **尾部**看：confinement 会前置 argv（`sandbox-local:330/339` =
 * `[...runnerArgv, '--', ...argv]`），confine 后 `argv[1]` 不再是 `-c`，但
 * `argv.at(-2)` 仍是。`spec.env.DSH_SHELL === '1'`（dsh-ops 独有）与
 * `stdin.data === ''`（空 stdin 对象，ctx.shell 是 'ignore'）把基础设施 spawn
 * （wsl-worker / result-storage / runtime-host / files / jobs）全部排除在外。
 * `script_path` 模式（argv 长度 2）天然不满足 `length >= 3`，不改写。
 *
 * ## 会话归因
 *
 * `spec.env.DSH_SESSION_ID` 由 `dsh-ops/lib/shells/session-execution.js:24/38`
 * 把 `dshEnv`（`shellEnv.collect(exec)` 的产物）合并进 env 而来。注意与
 * `ctx.shell` 侧的 `spec.dshEnv` 是两个不同字段，不要混读。缺失时退化 `unknown`
 * 桶，**改写照做**——归因失败不能阻断改写。
 */

import { execFileSync } from 'node:child_process';
import { recordRewrite } from './session-stats.js';

/** spawn 同步改写的超时；与 index.js 的异步改写同一量级。 */
const REWRITE_TIMEOUT_MS = 5000;
/** rtk 二进制；与 index.js 的 RTK_BIN 同一解析口径。 */
const RTK_BIN = process.env.RTK_BIN || 'rtk';
/** 幂等标记：重复 apply 不能包装两次。 */
export const SPAWN_PATCHED = Symbol.for('dsh-rtk.spawn-patched');
/** cordis traceable Proxy 背后的真身引用（全部用 Symbol.for，免 cordis import）。 */
const CORDIS_ORIGINAL = Symbol.for('cordis.original');

const warn = (...parts) => console.warn('[rtk-rewrite]', ...parts);

/**
 * 这段 argv 是否是「dsh-ops 的用户命令」。判据必须全部成立：
 * - `at(-2) === '-c'`：命令文本在尾部（confinement 前置 argv 也成立）；
 * - `env.DSH_SHELL === '1'`：dsh-ops 的 ENV_OVERRIDES 独有；
 * - `stdio.stdout.spill` 存在：collect 模式；
 * - `stdio.stdin.data === ''`：dsh-ops 的空 stdin 对象。
 * 五个基础设施 spawn（wsl-worker/result-storage/runtime-host/files/jobs）
 * 至少缺其中一项（T1 probe5 逐一验证过）。
 */
function isOpsBashCommand(spec) {
  const a = spec?.argv;
  if (!Array.isArray(a) || a.length < 3) return false;
  if (a.at(-2) !== '-c' || a.at(-1) === '') return false;
  if (spec.env?.DSH_SHELL !== '1') return false;
  if (spec.stdio?.stdout?.spill === undefined) return false;
  if (spec.stdio?.stdin?.data !== '') return false;
  return true;
}

/**
 * 同步问 rtk 要改写结果。返回改写后的命令文本，或 null（维持原命令）。
 *
 * 退出码契约与 index.js 的异步版一致（rtk rewrite：0 = 全 allow 改写，
 * 3 = 改写待宿主确认，1 = 无改写，2 = deny 且 stdout 永远不是命令）：
 * `execFileSync` 对非零退出码抛错，错误对象带 `status` 与 `stdout`。
 * 恒等回吐（stdout === 原命令）不采纳——这是递归防护的实际闸门：
 * `rtk git status` 会被 rtk 原样吐回（exit 3），比对后就维持原命令。
 * 前置一个 `startsWith('rtk ')` 快路径只是省一次 spawn，正确性由上面的
 * 恒等比对兜底。
 */
function rewriteSync(command) {
  if (typeof command !== 'string' || command === '') return null;
  if (command.startsWith('rtk ')) return null;
  let stdout;
  try {
    stdout = execFileSync(RTK_BIN, ['rewrite', '--', command],
      { timeout: REWRITE_TIMEOUT_MS, windowsHide: true, encoding: 'utf8' });
  } catch (error) {
    if (error?.code === 'ENOENT') return null;                    // rtk 不在 PATH
    const status = Number(error?.status);
    if (status === 3 && typeof error.stdout === 'string') stdout = error.stdout;  // 改写待确认
    else return null;                                             // 1/2/超时/其他 → 原样
  }
  const out = String(stdout ?? '').trim();
  if (out === '' || out === command) return null;
  return out;
}

/**
 * 包装 `ctx.subprocess` 的 `spawn`。幂等：已打过补丁的服务直接跳过。
 *
 * @param {object} subprocess ctx.subprocess（cordis traceable Proxy 或真身）。
 * @param {object} logger { log, warn } 形状的输出器。
 * @returns {() => void} 还原 disposer。
 */
export function patchSubprocessSpawn(subprocess, logger = { log: () => {}, warn }) {
  if (!subprocess || typeof subprocess.spawn !== 'function') {
    warn('subprocess.spawn 不可用，ops_bash 改写跳过');
    return () => {};
  }
  if (subprocess[SPAWN_PATCHED] === true) return () => {};   // 幂等

  // traceable Proxy 的属性读会透传到真身，两种取法等价；explicit get 兜底
  // 某些宿主把方法挂在原型上的布局。
  const target = subprocess[CORDIS_ORIGINAL] ?? subprocess;
  const original = target.spawn;
  if (typeof original !== 'function') {
    warn('subprocess.spawn 不是函数，ops_bash 改写跳过');
    return () => {};
  }

  const patched = function spawn(spec) {
    // 判据与改写只包自己的失败；original 的同步 throw 必须原样透传（硬契约 2）。
    if (isOpsBashCommand(spec)) {
      try {
        const command = spec.argv.at(-1);
        const rewritten = rewriteSync(command);
        if (rewritten) {
          logger.log(JSON.stringify(command), '->', JSON.stringify(rewritten), '[ops_bash]');
          const sessionId = typeof spec.env?.DSH_SESSION_ID === 'string' ? spec.env.DSH_SESSION_ID : '';
          try {
            recordRewrite(sessionId, { from: command, to: rewritten, workdir: spec.cwd ?? '', tool: 'ops_bash' });
          } catch { /* 记账失败只丢一条，绝不影响执行 */ }
          // 回填只换尾部命令文本；argv 是 readonly 数组，复制一份再改。
          const argv = spec.argv.slice();
          argv[argv.length - 1] = rewritten;
          return original.call(this, { ...spec, argv });
        }
      } catch (error) {
        warn('ops_bash rewrite skipped (' + (error?.message ?? error) + ')');
      }
    }
    return original.call(this, spec);
  };

  target.spawn = patched;
  // 标记打在调用方实际拿到的对象上（proxy），让 stats-plugin 的兜底判定能读到。
  try { subprocess[SPAWN_PATCHED] = true; } catch { /* 真身只读布局时兜底标记失效 */ }

  return () => {
    // 还原：只有仍是我们的包装时才恢复，避免覆盖第三方后续的 patch。
    if (target.spawn === patched) target.spawn = original;
    try { subprocess[SPAWN_PATCHED] = false; } catch { /* 同上 */ }
  };
}

/**
 * cordis 插件入口。subprocess 是核心服务，桌面端一定在；但保险起见
 * `ctx.inject` 动态等它——缺席时只丢改写能力，不能让插件永不激活。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  ctx.inject(['subprocess'], (subCtx) => {
    ctx.effect(
      () => patchSubprocessSpawn(subCtx.subprocess, { log, warn }),
      'rtk-spawn-rewrite',
    );
  });
}

const log = (...parts) => console.log('[rtk-rewrite]', ...parts);