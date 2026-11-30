/**
 * 本会话 rtk 改写台账 —— 进程内内存，不落盘。
 *
 * 为什么不用 rtk 自己的 history.db：那张表（`PRAGMA table_info(commands)`：
 * id / timestamp / original_cmd / rtk_cmd / input_tokens / output_tokens /
 * saved_tokens / savings_pct / exec_time_ms / project_path / invocation_id）
 * **没有会话列**。它能回答「哪个目录、省了多少」，回答不了「本次对话里改写了
 * 多少条」。会话维度只能由插件自己记：记录点就在改写发生的同一处，四项事实
 * （原文、改写后、目录、会话）当场齐全，零成本。
 *
 * 两类记录，绝不混算：
 *   - `rewritten`：走 ctx.shell、被 RtkShellExecutor 改写的命令。这是真正的
 *     「rtk 改写」。
 *   - `bypassed`：经 `tools/pre-execute` 观察到的、绕过 ctx.shell 的 shell 工具
 *     （当前 profile 下是 dsh-ops 的 `ops_bash`）执行的命令。它们**没有被改写**，
 *     只记「执行过」——分开计数才能如实暴露「为什么改写数是 0」。
 *
 * 两类都**不产生 token 数字**：`saved_tokens` 是 rtk 执行完自己写进 history.db
 * 的，改写本身不产生任何节省量。会话口径只给「次数」；节省量仍由 lib/stats.js
 * 从 history.db 读（那是项目/全局口径），两者不是一回事，UI 上分开写清楚。
 *
 * 存储：进程内 `Map<sessionId, bucket>`，每会话最多 500 条（超出淘汰最旧），
 * 进程重启即清零 —— 这正是「本次对话」的语义。
 *
 * 归因：记录时只存**原始**会话 id（子代理拿到的是子会话 id，不就地改写，
 * 保留事实）；读侧沿 `session.header.parentSession` 上溯到
 * `origin !== 'subagent'`（或 `delegationDepth === 0`）的根会话再合并。
 * 上溯失败时不猜父会话，计入 `unattributed` 并让 UI 明示。
 */

/** 每个会话保留的明细条数上限；超出淘汰最旧。 */
const MAX_ENTRIES_PER_SESSION = 500;
/** 进程内最多跟踪多少个会话；超出淘汰最早创建的那个。 */
const MAX_SESSIONS = 64;
/** 父子上溯的最大深度，防环。 */
const MAX_ROOT_DEPTH = 10;

/** 取不到会话 id 时的兜底桶名。它不参与任何会话的合并。 */
export const UNKNOWN_SESSION = 'unknown';

/** @type {Map<string, { entries: object[], rewritten: number, bypassed: number }>} */
const buckets = new Map();

/** 取（或创建）一个会话桶，并在超限时淘汰最旧的桶。 */
function bucketFor(sessionId) {
  let bucket = buckets.get(sessionId);
  if (bucket !== undefined) return bucket;
  bucket = { entries: [], rewritten: 0, bypassed: 0 };
  buckets.set(sessionId, bucket);
  while (buckets.size > MAX_SESSIONS) {
    const oldest = buckets.keys().next().value;
    if (oldest === undefined || oldest === sessionId) break;
    buckets.delete(oldest);
  }
  return bucket;
}

/** 往一个会话桶里追加一条，并维护计数与环形上限。 */
function push(kind, sessionId, entry) {
  const id = typeof sessionId === 'string' && sessionId !== '' ? sessionId : UNKNOWN_SESSION;
  const bucket = bucketFor(id);
  if (kind === 'rewritten') bucket.rewritten += 1;
  else bucket.bypassed += 1;
  bucket.entries.push(entry);
  if (bucket.entries.length > MAX_ENTRIES_PER_SESSION) {
    bucket.entries.splice(0, bucket.entries.length - MAX_ENTRIES_PER_SESSION);
  }
}

/**
 * 记一条「被 rtk 改写」的命令。
 *
 * 调用点在 index.js 的 RtkShellExecutor.execute()：改写命中时、super.execute 之前。
 * 本函数自己吞掉所有异常（外层调用点还有一层 try/catch），任何失败只让这一条
 * 不记账，绝不影响命令执行。
 *
 * @param {string} sessionId 原始会话 id（`spec.dshEnv.DSH_SESSION_ID`）。
 * @param {{ from?: string, to?: string, workdir?: string, tool?: string }} facts
 *   `tool` 记录命令的执行通道（`ctx.shell` = 官方 shell 工具，`ops_bash` =
 *   dsh-ops 的绕行工具经 spawn-rewrite 改写）；省略视为 `ctx.shell`。
 * @returns {boolean} 是否记账成功。
 */
export function recordRewrite(sessionId, facts = {}) {
  try {
    push('rewritten', sessionId, {
      at: Date.now(),
      kind: 'rewritten',
      from: String(facts.from ?? ''),
      to: String(facts.to ?? ''),
      workdir: String(facts.workdir ?? ''),
      tool: String(facts.tool ?? 'ctx.shell'),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * 记一条「绕过 ctx.shell、未被改写」的 shell 命令。
 *
 * 调用点在 lib/stats-plugin.js 的 `tools/pre-execute` 监听里，只对已知绕过
 * ctx.shell 的工具（`ops_bash`）生效。它只说明「执行过」，不代表改写过。
 *
 * @param {string} sessionId 原始会话 id（`exec.agent.session.header.id`）。
 * @param {{ command?: string, workdir?: string, tool?: string }} facts
 * @returns {boolean} 是否记账成功。
 */
export function recordBypass(sessionId, facts = {}) {
  try {
    push('bypassed', sessionId, {
      at: Date.now(),
      kind: 'bypassed',
      from: String(facts.command ?? ''),
      to: '',
      workdir: String(facts.workdir ?? ''),
      tool: String(facts.tool ?? ''),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * 沿 `parentSession` 上溯到根会话。
 *
 * 终止条件：`origin !== 'subagent'`、无 `parentSession`、或 `delegationDepth === 0`。
 * 会话 id 格式不统一（子会话是裸 uuid，父会话常带 `session-` 前缀），所以这里
 * 只做字符串相等比较，绝不假设前缀。
 *
 * @param {object} ctx 插件上下文（用来读 sessions）。
 * @param {string} sessionId 起点会话 id。
 * @param {number} [maxDepth] 最大上溯深度。
 * @returns {{ id: string, resolved: boolean }} 根会话 id；`resolved: false` 表示
 *   会话不可得或上溯超深，此时 `id` 只是尽力而为的结果。
 */
export function resolveRootSessionId(ctx, sessionId, maxDepth = MAX_ROOT_DEPTH) {
  let current = String(sessionId ?? '');
  if (current === '') return { id: '', resolved: false };
  for (let depth = 0; depth < maxDepth; depth += 1) {
    let header;
    try {
      header = ctx?.get?.('sessions')?.get?.(current)?.header;
    } catch {
      header = undefined;
    }
    if (header === undefined || header === null || typeof header !== 'object') {
      return { id: current, resolved: false };
    }
    const parent = typeof header.parentSession === 'string' ? header.parentSession : '';
    if (header.origin !== 'subagent' || parent === '' || header.delegationDepth === 0) {
      return { id: current, resolved: true };
    }
    if (parent === current) return { id: current, resolved: false };
    current = parent;
  }
  return { id: current, resolved: false };
}

/**
 * 取某个会话（含其所有子代理会话）的台账快照。
 *
 * @param {object} ctx 插件上下文。
 * @param {string} sessionId 前端传入的当前会话 id。
 * @returns {{
 *   id: string, commands: number, rewritten: number, bypassed: number,
 *   unattributed: number, subagents: number,
 *   entries: { at: number, kind: string, from: string, to: string,
 *              workdir: string, tool: string, sessionId: string, subagent: boolean }[]
 * }}
 *   `commands` = rewritten + bypassed；`subagents` 是并入本会话的子会话个数。
 *
 *   `unattributed` 恒为 0，保留字段只为不破坏既有 HTTP 契约：单会话读数里不该
 *   出现任何「可能属于别人」的条目（D1）。全局的无法归因数字见
 *   {@link globalUnattributed}，它不进任何单会话快照。
 */
export function sessionSnapshot(ctx, sessionId) {
  const wanted = String(sessionId ?? '');
  const out = {
    id: wanted,
    commands: 0,
    rewritten: 0,
    bypassed: 0,
    // 恒为 0，理由见函数文档（D1：单会话读数不得包含无法证明属于它的条目）。
    unattributed: 0,
    subagents: 0,
    entries: [],
  };
  if (wanted === '') return out;

  const childIds = new Set();
  const merge = (bucket, rawId, isSubagent) => {
    if (isSubagent) childIds.add(rawId);
    out.rewritten += bucket.rewritten;
    out.bypassed += bucket.bypassed;
    for (const entry of bucket.entries) {
      out.entries.push({ ...entry, sessionId: rawId, subagent: isSubagent });
    }
  };

  for (const [rawId, bucket] of buckets) {
    // 请求方自己的桶直接计入：它明确属于本会话，不需要上溯。
    if (rawId === wanted) {
      merge(bucket, rawId, false);
      continue;
    }
    // 无会话 id 的记录（`unknown` 桶）不属于任何具体会话：它既不是本会话的
    // 证据，也不是「本会话有未归因条目」的证据。把它算给任意会话就是把别人的
    // 命令冒充成本会话的（D1）。只有 `unknown` 桶自己查询时才看得见这些条目。
    if (rawId === UNKNOWN_SESSION) continue;
    const root = resolveRootSessionId(ctx, rawId);
    // 具名会话上溯失败时同样不串进来：它是一个具体会话，只是我们不知道它挂在
    // 谁下面。无法证明与本会话相关，就不能计入本会话的任何字段。它仍会出现在
    // `globalUnattributed()` 里，作为全局口径的「无法归因」数字。
    if (!root.resolved) continue;
    if (root.id !== wanted) continue;
    merge(bucket, rawId, true);
  }

  out.commands = out.rewritten + out.bypassed;
  out.subagents = childIds.size;
  out.entries.sort((a, b) => a.at - b.at);
  return out;
}

/**
 * 全局口径的「无法归因」条数 —— 进程内所有解析不到根会话的具名桶的条目总和。
 *
 * 这是给诊断/日志用的**全局**数字，刻意不塞进任何单会话快照：一个会话的读数
 * 只能包含能证明属于它的条目（D1 的教训）。`unknown` 桶不计入——它连会话 id 都
 * 没有，不是「归因失败」，是「没有归因对象」。
 *
 * @param {object} ctx 插件上下文。
 * @returns {number}
 */
export function globalUnattributed(ctx) {
  let total = 0;
  for (const [rawId, bucket] of buckets) {
    if (rawId === UNKNOWN_SESSION) continue;
    if (resolveRootSessionId(ctx, rawId).resolved) continue;
    // 用累计计数而不是 entries.length：后者受 500 条明细窗口裁剪，桶里实际有 600 条时
    // 会报 500，与 commands 的口径对不上（P2-1）。
    total += bucket.rewritten + bucket.bypassed;
  }
  return total;
}

/** 测试与诊断用：清空全部台账（不导出到 HTTP，任何路由都不调它）。 */
export function resetSessionStats() {
  buckets.clear();
}

/** 测试与诊断用：当前跟踪的会话桶个数。 */
export function sessionBucketCount() {
  return buckets.size;
}
