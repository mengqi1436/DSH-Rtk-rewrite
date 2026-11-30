/**
 * 统计路由插件 —— 与 shell executor 分开成两个 cordis 条目，各有各的 id。
 *
 * 为什么不并进 index.js：那个模块的默认导出是 `RtkShellExecutor` 类（cordis 的
 * class 形态插件，`static inject` 才是它的依赖声明），没有 `apply` 可以挂第二件事。
 * 把它改成 `{inject, apply}` 对象形态会同时改写基类解析与 execute 覆盖的加载路径，
 * 属于对既有行为的多余改动。这里另起一个 `{inject, apply}` 模块，patch 里插一行即可，
 * 两边互不影响：路由挂了，命令改写照跑；路由没挂，也只是没有读数。
 *
 * webServer 用 `ctx.inject(['webServer'], ...)` 而不是静态 `inject`：桌面端 webServer
 * 的激活晚于插件加载，静态声明会让整个插件等它、等不到就永不激活（db-tool 与
 * dsh-connect-workbuddy 都踩过这条）。sessions / connection 同理按需可选读取。
 *
 * 本模块同时承担第二件事：**绕过 ctx.shell 的 shell 命令记账（兜底）**。
 * `ops_bash`（dsh-ops 的 bash 工具，`lib/shells/execution.js:142` 直接
 * `ctx.subprocess.spawn`）不走 ctx.shell，因此永远不会被 RtkShellExecutor 改写。
 * 2026-12-01 起主改写由 `lib/spawn-rewrite.js` 承担：它包装 `ctx.subprocess.spawn`，
 * 让这类命令也走 `rtk rewrite`（记 `rewritten`）。本模块的 `tools/pre-execute`
 * 监听器退为**兜底**——只在该包装缺席时（老宿主没有 subprocess 服务、或
 * spawn-rewrite 加载失败）才把这类命令记成 `bypassed`；包装生效时跳过，
 * 避免同一条命令既记 `bypassed` 又记 `rewritten` 的双重计数。
 *
 * 只认白名单里的工具名（当前仅 `ops_bash`）：反过来判会漏统计，但绝不会把
 * 走 ctx.shell 的官方 `pwsh` / `Bash` 重复计一遍。
 */

import { handleStatsRequest } from './http.js';
import { recordBypass } from './session-stats.js';
import { SPAWN_PATCHED } from './spawn-rewrite.js';

/** 路由前缀：与 client/client.js 里的 API 常量必须一致。 */
export const ROUTE_PREFIX = '/rtk-stats/api';

/**
 * 已知绕过 ctx.shell、因此永远不会被 rtk 改写的 shell 工具名。
 *
 * 目前只有 dsh-ops 的 `ops_bash`（`dsh-ops/lib/policy.js:21` 的
 * `publicToolName(IN_PROCESS_TOOLS[0])`，工具定义在
 * `dsh-ops/lib/shells/tool.js:216`，命令参数名 `command`）。
 * 官方 `pwsh` / `pwsh_persistent` / `Bash` 走 ctx.shell，由 index.js 记
 * `rewritten`，这里**不能**再计一遍。
 *
 * ⚠️ 维护约定：若将来 `ops_bash` 改造成走 ctx.shell（那就意味着它也会被 rtk 改写），
 * 必须把它从这个集合里删掉，否则同一条命令会既记 `bypassed` 又记 `rewritten`，
 * 变成双重计数。反过来说，新增任何**绕过 ctx.shell** 的 shell 工具时都要加进来，
 * 漏加只会少统计，不会多统计。
 */
export const BYPASS_SHELL_TOOLS = new Set(['ops_bash']);

const log = (...parts) => console.log('[rtk-rewrite]', ...parts);
const warn = (...parts) => console.warn('[rtk-rewrite]', ...parts);

/**
 * 注册统计路由。没有任何强制依赖：webServer 不来就什么都不做。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
/**
 * 从一次工具执行里取出会话 id。
 *
 * `exec.agent.session.header.id` 是发起这次调用的 agent 所属会话（与
 * `dsh-shell-env` 填 `DSH_SESSION_ID` 的口径一致）；子代理拿到的是子会话 id，
 * 由读侧沿 `parentSession` 上溯合并。`agent` 缺失时返回空串，记账会落到
 * `unknown` 桶，不猜会话。
 *
 * @param {object} exec 工具执行对象。
 * @returns {string}
 */
function executionSessionId(exec) {
  try {
    const id = exec?.agent?.session?.header?.id;
    return typeof id === 'string' ? id : '';
  } catch {
    return '';
  }
}

/** 取一次执行的命令文本：`command` 优先，其次 `script_path`（dsh-ops 的脚本模式）。 */
function executionCommand(args) {
  if (args === null || typeof args !== 'object') return '';
  if (typeof args.command === 'string' && args.command !== '') return args.command;
  if (typeof args.script_path === 'string' && args.script_path !== '') return `[script] ${args.script_path}`;
  return '';
}

export function apply(ctx) {
  // 记账是纯旁路：监听器永远 next()，不改任何决策，任何异常都只丢一条记录。
  // 外层再兜一层 try：宿主没有 ctx.on（早于 tools 瀑布的内核）时挂不上监听，
  // 只该丢记账能力，不能让下面的统计路由跟着一起挂掉。
  try {
    ctx.effect(
      () =>
        ctx.on('tools/pre-execute', (exec, next) => {
          try {
            const toolName = typeof exec?.name === 'string' ? exec.name : '';
            if (BYPASS_SHELL_TOOLS.has(toolName)) {
              // 包装层（spawn-rewrite）生效时，ops_bash 命令由它改写并记
              // `rewritten`；这里再记 `bypassed` 就是双重计数。标记打在
              // subprocess 服务上，包装缺席（老宿主 / spawn-rewrite 加载失败）
              // 时为 undefined，本兜底才接管。
              let patched = false;
              try { patched = ctx.get?.('subprocess')?.[SPAWN_PATCHED] === true; } catch { /* 保守按未打补丁处理 */ }
              if (patched) return next();
              const args = exec?.arguments;
              recordBypass(executionSessionId(exec), {
                command: executionCommand(args),
                workdir: args !== null && typeof args === 'object' && typeof args.workdir === 'string'
                  ? args.workdir
                  : '',
                tool: toolName,
              });
            }
          } catch (error) {
            warn('session bypass accounting skipped (' + (error?.message ?? error) + ')');
          }
          return next();
        }),
      'rtk-session-bypass-accounting',
    );
  } catch (error) {
    warn('session bypass accounting unavailable (' + (error?.message ?? error) + ')');
  }

  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(
      () =>
        webCtx.webServer.register({
          kind: 'prefix',
          path: ROUTE_PREFIX,
          handler: async (req, res) => {
            try {
              await handleStatsRequest(req, res, webCtx);
            } catch (error) {
              // 统计是只读旁路：任何异常都只让这一次请求 500，不向上抛。
              warn('stats route failed (' + (error?.message ?? error) + ')');
              if (!res.headersSent) {
                res.statusCode = 500;
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.end(JSON.stringify({ ok: false, error: 'internal error' }));
              }
            }
          },
        }),
      'rtk-stats-route',
    );
    log('stats route mounted at ' + ROUTE_PREFIX);
  });
}
