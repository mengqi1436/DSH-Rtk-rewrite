/**
 * 统计路由：把 lib/stats.js 的数字经同源 HTTP 交给对话框下方的那条读数。
 *
 * 挂在 DSH 的 ctx.webServer 上（kind: 'prefix'），路径 `/rtk-stats/api`。
 * 同源意味着前端不需要额外凭据，但也意味着必须自己过宿主的连接栅栏：
 * 0.2.0-rc.1 起插件前缀路由不经宿主鉴权，必须显式调用
 * `ctx.connection.requestRejection(req)`（db-tool 踩过同一个坑）。
 *
 * 只有两个端点：
 *   GET /rtk-stats/api/summary?sessionId=<id>   → 全局 + 本项目 + 本次会话三份数字
 *   GET /rtk-stats/api/health                   → 探活，UI 用它判断读数该不该显示
 *
 * sessionId 有两个用途，互不相同：
 *   1. 解析「当前项目」：会话 header.cwd 是权威，回退到 query 里的 cwd。
 *      解析不到项目时 project 为 null，前端只显示全局数字。
 *   2. 解析「本次会话」：`session` 字段来自 lib/session-stats.js 的进程内台账，
 *      按会话归并（子代理会话沿 parentSession 上溯并入根会话）。
 *
 * 三份数字口径不同，前端不许混算：
 *   - total / project：rtk 自己的 history.db，跨会话、含历史，带 saved_tokens；
 *   - session：本进程内存台账，只有次数，**没有 token 数**（改写本身不产生
 *     saved_tokens，那是 rtk 执行完才写进 history.db 的）。session 内再分
 *     `rewritten`（走 ctx.shell、被改写过）与 `bypassed`（ops_bash 之类绕过
 *     ctx.shell、从未被改写）两个计数。
 */

import { readRtkStats } from './stats.js';
import { globalUnattributed, sessionSnapshot } from './session-stats.js';

/** 从会话 header 里取 cwd；会话不可得时返回空串。 */
function sessionCwd(ctx, sessionId) {
  if (typeof sessionId !== 'string' || sessionId === '') return '';
  try {
    const session = ctx.get?.('sessions')?.get?.(sessionId);
    const cwd = session?.header?.cwd;
    return typeof cwd === 'string' ? cwd : '';
  } catch {
    return '';
  }
}

/** 写一个 JSON 响应。 */
function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

/**
 * 处理一次统计请求。
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {object} ctx 插件上下文（用来读 sessions / connection）
 */
export async function handleStatsRequest(req, res, ctx) {
  // 宿主连接栅栏优先：401/403 由这里兜底写出 JSON（宿主只返回状态码）。
  const rejection = ctx.get?.('connection')?.requestRejection?.(req);
  if (rejection !== undefined && rejection !== null) {
    json(res, rejection, {
      ok: false,
      code: rejection === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN',
      error: rejection === 401
        ? 'unauthorized: browser authentication required'
        : 'forbidden: untrusted request',
    });
    return;
  }

  const url = new URL(req.url ?? '/', 'http://localhost');
  // prefix 路由收到的 url 仍带完整前缀，取最后一段当端点名。
  const endpoint = url.pathname.replace(/\/+$/, '').split('/').pop() ?? '';

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    json(res, 405, { ok: false, error: 'method not allowed' });
    return;
  }

  if (endpoint === 'health') {
    json(res, 200, { ok: true });
    return;
  }

  if (endpoint !== 'summary') {
    json(res, 404, { ok: false, error: 'unknown endpoint' });
    return;
  }

  const sessionId = url.searchParams.get('sessionId') ?? '';
  const cwd = sessionCwd(ctx, sessionId) || (url.searchParams.get('cwd') ?? '');
  const summary = await readRtkStats({ cwd });
  // 台账是纯内存读取，不会失败；即便 readRtkStats 返回 ok:false，session 照给。
  //
  // `unattributed` 是**全局**口径（进程内所有上溯失败的具名桶），刻意不塞进 session：
  // 单会话读数不能包含无法证明属于它的条目（D1）。放在顶层是为了让这个数字真的有人
  // 读——只在测试里被调用的导出等于丢进黑洞（P1-2）。
  json(res, 200, {
    ...summary,
    session: sessionSnapshot(ctx, sessionId),
    unattributed: globalUnattributed(ctx),
  });
}
