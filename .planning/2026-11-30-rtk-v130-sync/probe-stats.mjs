// 只读探针：真实 history.db 的 schema 与 lib/stats.js / lib/http.js 的读数链路。
import { DatabaseSync } from 'node:sqlite';
import { readRtkStats, resolveHistoryDb, normalizeProjectPath } from '../../lib/stats.js';
import { handleStatsRequest } from '../../lib/http.js';

const db = resolveHistoryDb();
console.log('[1] resolveHistoryDb() =', db);
if (!db) process.exit(1);

const raw = new DatabaseSync(db, { readOnly: true });
console.log('[2] PRAGMA user_version =', JSON.stringify(raw.prepare('PRAGMA user_version').all()));
console.log('[3] tables =', JSON.stringify(raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name)));
console.log('[4] commands 列 =', JSON.stringify(raw.prepare('PRAGMA table_info(commands)').all().map(c => c.name + ':' + c.type + (c.notnull ? ' NOTNULL' : ' NULLABLE'))));
console.log('[5] 行数 =', JSON.stringify(raw.prepare('SELECT COUNT(*) AS n FROM commands').all()));
console.log('[6] 按 project_path 分组 =', JSON.stringify(raw.prepare('SELECT project_path, COUNT(*) AS n, SUM(saved_tokens) AS s, SUM(input_tokens) AS i, SUM(output_tokens) AS o FROM commands GROUP BY project_path').all()));
console.log('[7] invocation_id 非空数 =', JSON.stringify(raw.prepare('SELECT COUNT(invocation_id) AS n FROM commands').all()));
raw.close();

const stats = await readRtkStats({ cwd: process.cwd() });
console.log('[8] readRtkStats(cwd=本仓库) =', JSON.stringify(stats));
console.log('[9] normalizeProjectPath(cwd) =', JSON.stringify(normalizeProjectPath(process.cwd())));

const statsNoCwd = await readRtkStats({});
console.log('[10] readRtkStats(无 cwd) =', JSON.stringify(statsNoCwd));

function mkRes() {
  const out = { statusCode: 0, headers: {}, body: '' };
  return {
    out,
    get statusCode() { return out.statusCode; },
    set statusCode(v) { out.statusCode = v; },
    setHeader(k, v) { out.headers[k.toLowerCase()] = v; },
    end(b) { out.body = b === undefined ? '' : String(b); },
    get headersSent() { return out.body !== ''; },
  };
}
const noServices = { get: () => undefined };
async function call(url, method = 'GET', ctx = noServices) {
  const res = mkRes();
  await handleStatsRequest({ method, url, headers: {} }, res, ctx);
  let parsed = null;
  try { parsed = JSON.parse(res.out.body); } catch { parsed = res.out.body; }
  return { status: res.out.statusCode, headers: res.out.headers, body: parsed };
}
console.log('[11] GET health      =', JSON.stringify(await call('/rtk-stats/api/health')));
console.log('[12] GET summary     =', JSON.stringify(await call('/rtk-stats/api/summary?cwd=' + encodeURIComponent(process.cwd()))));
console.log('[13] GET 405         =', JSON.stringify(await call('/rtk-stats/api/summary', 'POST')));
console.log('[14] GET 404         =', JSON.stringify(await call('/rtk-stats/api/bogus')));
const fenced = { get: (n) => n === 'connection' ? { requestRejection: () => 401 } : undefined };
console.log('[15] 栅栏 401        =', JSON.stringify(await call('/rtk-stats/api/summary', 'GET', fenced)));
const sess = { get: (n) => n === 'sessions' ? { get: (id) => id === 's1' ? { header: { cwd: process.cwd() } } : undefined } : undefined };
console.log('[16] 会话 cwd 生效   =', JSON.stringify(await call('/rtk-stats/api/summary?sessionId=s1&cwd=D:/Code/wrong', 'GET', sess)));
