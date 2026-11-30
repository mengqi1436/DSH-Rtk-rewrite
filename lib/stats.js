/**
 * rtk 节省统计 —— 从 rtk 自己的历史库读，不解析 `rtk gain` 的文本输出。
 *
 * 数据源：`<rtk data dir>/history.db`（Windows: %LOCALAPPDATA%\\rtk\\history.db，
 * 其他平台: $XDG_DATA_HOME/rtk/history.db 或 ~/.local/share/rtk/history.db）。
 * `rtk gain` 只是这张表的只读投影：它一次只给汇总、不按项目切分。`-f json`
 * 在 rtk 1.3.0 下的字段变多了 —— `output_accounting` / `commands` /
 * `recall_events` 三块只在显式加 `--history` 时才出现（`commands[]` 与
 * `recall_events[]` 各限 100 行），summary 那 8 个字段不变。我们刻意不解析它、
 * 直接读表：表带 project_path 与逐条 saved_tokens，一次 SELECT 就拿到全量聚合，
 * 不受那 100 行截断影响，因此「本会话/本项目省了多少、跑了多少次命令」一条 SQL
 * 就能算出来。
 *
 * 同样刻意不读的还有 v1.3.0 给 commands 表新增的可空列 `invocation_id`
 * （`src/core/tracking.rs:695` 的第三条 `add_column_if_missing`，迁移后
 * `PRAGMA table_info(commands)` 末尾多出它、user_version=4）：它只用于把 recall
 * 事件归因回发起调用的那条命令（`rtk gain -f json --history` 里
 * `output_accounting.commands_without_invocation_id` 就是这个口径），与「省了多少
 * token」无关，所以下面的 SELECT 既不投影它也不按它分组。
 *
 * 设计约束：
 *  - 只读打开（readOnly），绝不写 rtk 的库。
 *  - 任何失败（库不存在、node:sqlite 不可用、表结构变了）都 fail-open 返回
 *    { ok: false, error }，让 UI 显示「统计不可用」而不是让插件崩。
 *  - project_path 由 rtk 写成 Windows 的 \\\\?\\ 前缀长路径，比较前统一规范化。
 */

import { existsSync } from 'node:fs';
import path from 'node:path';

/** rtk 的本地数据目录候选，按优先级排列。 */
function historyCandidates() {
  const out = [];
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) out.push(path.join(localAppData, 'rtk', 'history.db'));
  const xdg = process.env.XDG_DATA_HOME;
  if (xdg) out.push(path.join(xdg, 'rtk', 'history.db'));
  const home = process.env.HOME || process.env.USERPROFILE;
  if (home) {
    out.push(path.join(home, '.local', 'share', 'rtk', 'history.db'));
    out.push(path.join(home, 'AppData', 'Local', 'rtk', 'history.db'));
  }
  return out;
}

/** 找到第一个存在的 history.db，找不到返回 null。 */
export function resolveHistoryDb() {
  for (const candidate of historyCandidates()) {
    try {
      if (existsSync(candidate)) return candidate;
    } catch { /* 不可读路径 */ }
  }
  return null;
}

/**
 * 规范化 rtk 记录的 project_path 以便比较：
 * 去掉 Windows 长路径前缀 \\\\?\\、统一斜杠与大小写、去掉尾部分隔符。
 */
export function normalizeProjectPath(value) {
  let text = String(value ?? '').trim();
  if (text === '') return '';
  text = text.replace(/^\\\\\?\\/, '');
  text = text.replace(/\\/g, '/');
  text = text.replace(/\/+$/, '');
  return text.toLowerCase();
}

/**
 * 读 rtk 历史库的汇总。
 *
 * @param {object} [options]
 * @param {string} [options.cwd] 当前项目目录；给出时同时返回该项目维度的数字。
 * @param {string} [options.db] 显式指定 history.db 路径（测试注入用，省略则按平台候选查找）。
 * @returns {{ ok: true, total: Summary, project: Summary | null, db: string }
 *          | { ok: false, error: string, db: string | null }}
 *
 * Summary = { commands, saved, input, output, pct, lastAt }
 */
export async function readRtkStats(options = {}) {
  const db = options.db ?? resolveHistoryDb();
  if (db === null) {
    return { ok: false, error: 'rtk history.db not found', db: null };
  }
  let handle;
  try {
    // node:sqlite 自 Node 22.5 起内置；Node 20 上没有这个模块。动态导入让
    // 「宿主版本不支持」退化成 ok:false 的一条错误，而不是模块加载期的硬崩。
    const { DatabaseSync } = await import('node:sqlite');
    handle = new DatabaseSync(db, { readOnly: true });
    const rows = handle
      .prepare(
        `SELECT project_path,
                COUNT(*) AS commands,
                COALESCE(SUM(saved_tokens), 0) AS saved,
                COALESCE(SUM(input_tokens), 0) AS input,
                COALESCE(SUM(output_tokens), 0) AS output,
                MAX(timestamp) AS lastAt
           FROM commands
          GROUP BY project_path`,
      )
      .all();
    const wanted = normalizeProjectPath(options.cwd);
    const total = { commands: 0, saved: 0, input: 0, output: 0, pct: 0, lastAt: null };
    const project = wanted === '' ? null : { commands: 0, saved: 0, input: 0, output: 0, pct: 0, lastAt: null };
    for (const row of rows) {
      const commands = Number(row.commands) || 0;
      const saved = Number(row.saved) || 0;
      const input = Number(row.input) || 0;
      const output = Number(row.output) || 0;
      for (const bucket of [total, project]) {
        if (bucket === null) continue;
        if (bucket === project && normalizeProjectPath(row.project_path) !== wanted) continue;
        bucket.commands += commands;
        bucket.saved += saved;
        bucket.input += input;
        bucket.output += output;
        if (row.lastAt && (bucket.lastAt === null || String(row.lastAt) > String(bucket.lastAt))) {
          bucket.lastAt = row.lastAt;
        }
      }
    }
    for (const bucket of [total, project]) {
      if (bucket === null) continue;
      // pct 的分母是「原本要进上下文的量」= 实际输出 + 省下的量。
      const before = bucket.output + bucket.saved;
      bucket.pct = before > 0 ? Math.round((bucket.saved / before) * 1000) / 10 : 0;
    }
    return { ok: true, total, project, db };
  } catch (error) {
    return { ok: false, error: error?.message ?? String(error), db };
  } finally {
    try { handle?.close(); } catch { /* 已关闭 */ }
  }
}
