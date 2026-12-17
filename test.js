/**
 * rtk-rewrite 验证套件 —— 零依赖，`node test.js` 直接跑，不引任何测试框架。
 *
 * 设计原则（上一版 test.js 把 rtkRewrite 抄了一份自己测自己，属于「测试重复实现」，
 * 测不出真实代码的任何回归）：
 *
 *  1. 纯函数：index.js 只要导出了可测的判定函数，就直接 import 测（见 PURE_CANDIDATES）。
 *  2. 不可导出的内部路径（rtkRewrite / execute 分支）：用**可注入的假 rtk** 跑真实代码。
 *     假 rtk = `RTK_BIN` 指向 node 可执行体 + cwd 里放一个叫 `rewrite` 的脚本，
 *     由 `FAKE_SCENARIO` 控制 exit 0/1/2/3/7、超时、崩溃；`FAKE_LOG` 记录每次调用，
 *     用来断言「递归防护真的没去调 rtk」。
 *  3. 宿主依赖（@deepseek-ai/dsh-pwsh-sandbox）用一个假包顶上，通过
 *     `DSH_INSTALL_PACKAGE_JSON` 注入，从而不需要 node_modules 也能加载 index.js。
 *  4. 真 rtk 用绝对路径调，做命令族冒烟；rtk 当前行为即时当 oracle，不在测试里硬编码输出。
 *
 * 环境变量：
 *   RTK_TEST_TARGET  被测模块（相对本文件），默认 ./index.js —— 变异测试靠它指向变异副本
 *   RTK_TEST_SOFT=1  把「与上游契约不符但非阻断」的差异降级为 WARN 而非 FAIL（变异测试用）
 *   RTK_TEST_FAST=1  跳过需要真 rtk 的组（C2/F/G 与 E1b），只跑假 rtk 覆盖的逻辑组。
 *                    CI runner 上没有 rtk，所以 CI 必须用这个模式；新增的真 rtk 用例一律
 *                    归入 C2/F/G/E1b 之一并先判 FAST，否则会让 CI 变红。
 *   RTK_TEST_PLATFORM  被测平台（仅 I 组经 loadExecutor 传入）：index.js 模块加载时
 *                      读它选基类，用于在 Windows 测机上跑 linux/darwin 分支
 */
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const TARGET_PATH = process.env.RTK_TEST_TARGET
  ? path.resolve(ROOT, process.env.RTK_TEST_TARGET)
  : path.join(ROOT, 'index.js');
const SOFT = process.env.RTK_TEST_SOFT === '1';
const FAST = process.env.RTK_TEST_FAST === '1';

// ────────────────────────────── 断言与统计 ──────────────────────────────

const results = [];
/** @param {string} group @param {string} name @param {boolean} ok @param {string} [detail] @param {boolean} [soft] */
function check(group, name, ok, detail, soft = false) {
  results.push({ group, name, ok: !!ok, detail: detail || '', soft });
  return !!ok;
}

/** 与上游契约不符但属「优化/低危」的断言：默认仍 FAIL，SOFT=1 时降级为 WARN。 */
function checkDivergence(group, name, ok, detail) {
  return check(group, name, ok, detail, SOFT);
}

function eq(group, name, actual, expected, soft = false) {
  const ok = actual === expected;
  return check(group, name, ok, ok ? '' : `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`, soft);
}

// ────────────────────────────── 临时沙箱 ──────────────────────────────

const TMP = path.join(os.tmpdir(), `rtk-rw-verify-${process.pid}`);
const FAKE_BIN = path.join(TMP, 'fakebin');
const FAKE_DSH = path.join(TMP, 'fakedsh');
const LOG_FILE = path.join(TMP, 'rtk-calls.log');

function setupSandbox() {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(FAKE_BIN, { recursive: true });
  mkdirSync(path.join(FAKE_DSH, 'node_modules', '@deepseek-ai', 'dsh-pwsh-sandbox'), { recursive: true });

  // 假 rtk：node 把 execFile 的第一项（`rewrite`）当脚本路径，因此执行时
  //   process.argv = [node, <.../rewrite>, ...真正传给 rtk 的参数]
  // scriptArgs = process.argv.slice(2) 即「rtk 收到的参数」，不含子命令名：
  //   plugin 传 ['rewrite', cmd]        → scriptArgs = [cmd]          （v1.3.0 前的条件式形态）
  //   plugin 传 ['rewrite', '--', cmd]  → scriptArgs = ['--', cmd]     （P1-1 的修法，现为唯一形态）
  // 插件现已**恒传** `--`（对齐上游 delegate 契约，见 index.js 的 argv 构造处），所以
  // 「未隔离」分支不再是被测代码会走到的路径 —— 它只作防回归取证保留：万一将来有人把
  // argv 改回「只在命令以 - 开头时才加 --」，假 rtk 立刻复现 clap 把 -h 当自己的 flag
  // → HELP 文本到 stdout + exit 0 的 P1-1 原貌，E1a 的守护断言随即变红。
  // 假 rtk 复刻真 rtk 的 clap 语义：未隔离且命令以 "-" 开头 → HELP 文本到 stdout + exit 0。
  // 这样即使 CI runner 上没有 rtk，也能在 P1-1 的正反两面锁住回归。
  //
  // 保真度边界（别拿假 rtk 反推真 rtk 语义）：
  //  - 有 `--` 隔离时，11 条命令里只有 6 条与真 rtk 完全一致，5 条不一致：
  //    复合命令（假 rtk 不逐段改写）、`FOO=1 git status`（假 rtk 把前缀吞进 argv 而非保留）、
  //    `cat -n f.txt`（假 rtk 不模拟 `read` 重映射）、`git status; git log`（同复合）。
  //    原因：假 rtk 只在整串前机械加 `rtk `，不模拟分段改写、别名重映射与 ENV 前缀保留。
  //    A/C 组只依赖「单段、无别名」语义，故不受影响；但**别拿假 rtk 反推真 rtk 语义**。
  //  - 无 `--` 时假 rtk 比真 rtk 0.49.0 **更严格**：真 rtk 只对 -h/--help/-hh 吐 help，
  //    假 rtk 对任何 leading-dash 命令都吐。方向是安全的 —— 过严只会让测试更强，
  //    不会造成假绿；但也意味着「假 rtk 通过」不等于「真 rtk 的全部 flag 语义已覆盖」。
  writeFileSync(path.join(FAKE_BIN, 'rewrite'), `'use strict';
const fs = require('node:fs');
const scriptArgs = process.argv.slice(2);
const isolated = scriptArgs[0] === '--';
const cmd = isolated ? (scriptArgs[1] ?? '') : (scriptArgs[0] ?? '');
const scenario = process.env.FAKE_SCENARIO || 'exit3';
if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ scenario, cmd, isolated, argv: scriptArgs }) + '\\n');
if (cmd.startsWith('-')) {
  // 未隔离：clap 把 -h 当自己的 flag → help 到 stdout + exit 0（P1-1 的成因）
  if (!isolated) {
    process.stdout.write('Rewrite a raw command to its RTK equivalent' + String.fromCharCode(10) + 'Usage: rtk.exe rewrite [OPTIONS] [ARGS]...' + String.fromCharCode(10) + 'Options:');
    process.exit(0);
  }
  // 已隔离：rtk 把 -h 当普通命令文本 → 无可改写内容，exit 1 无输出（实测真 rtk 行为）
  process.exit(1);
}
if (scenario === 'timeout') { setTimeout(() => {}, 120000); }
else if (scenario === 'crash') { throw new Error('fake rtk exploded'); }
else if (scenario === 'crash70') { process.stderr.write('fake rtk exploded' + String.fromCharCode(10)); process.exit(70); }
else if (scenario === 'exit3') {
  // 复刻真 rtk 1.2.1 的两条实测性质（规范 2 节）：
  //   1) 比较与回吐都基于 trim 后的行：'  rtk git status' -> exit 3 + 'rtk git status'
  //   2) 恒等守卫 trimmed.startsWith('rtk ') || trimmed === 'rtk' 原样回吐，不加前缀
  // 少了这两条，C 组「前置空白」用例会测到一个真 rtk 给不出的 'rtk    rtk git status'。
  const t = cmd.trim();
  const isRtkForm = t === 'rtk' || t.startsWith('rtk ');
  process.stdout.write(isRtkForm ? t : 'rtk ' + cmd);
  process.exit(3);
}
else if (scenario === 'identity') { process.stdout.write(cmd); process.exit(3); }
else if (scenario === 'exit1') { process.exit(1); }
else if (scenario === 'exit0run') { process.stdout.write('rtk ' + cmd); process.exit(0); }
else if (scenario === 'exit0empty') { process.exit(0); }
else if (scenario === 'deny2empty') { process.exit(2); }
else if (scenario === 'deny2msg') { process.stdout.write('rtk: pipeline rule blocked this pipeline' + String.fromCharCode(10)); process.exit(2); }
else if (scenario === 'whitespace') { process.stdout.write('\\n\\n  rtk ' + cmd + '  \\n\\n'); process.exit(3); }
else if (scenario === 'weird7') { process.stdout.write('rtk weird'); process.exit(7); }
else if (scenario === 'weird7empty') { process.exit(7); }
else if (scenario === 'exit3empty') { process.exit(3); }
else if (scenario === 'blank') { process.stdout.write('   ' + String.fromCharCode(10) + String.fromCharCode(9) + ' ' + String.fromCharCode(10)); process.exit(3); }
else if (scenario === 'crashout') { process.stdout.write('partial'); process.exit(1); }
else if (scenario === 'hugeout') { process.stdout.write('rtk ' + cmd + ' ' + 'x'.repeat(60000)); process.exit(3); }
else { process.exit(0); }
`);

  // 假 dsh 安装：index.js 只从它取 SandboxPwshExecutor，并调用 execute()。
  // 执行器支持上游真实会抛错的形态，由 globalThis.__FAIL_MODE 切换：
  //   sandbox       改写版命令（rtk 前缀）执行时抛 SandboxUnavailableError —— confine 准备失败
  //   abort-always  改写版命令抛 AbortError —— 上游 spawn 前的 throwIfAborted()
  //   abort-check   signal 已取消时抛 AbortError
  //   未设置        正常返回
  writeFileSync(path.join(FAKE_DSH, 'package.json'), JSON.stringify({ name: 'fake-dsh-install', version: '0.0.0' }));
  const pkgDir = path.join(FAKE_DSH, 'node_modules', '@deepseek-ai', 'dsh-pwsh-sandbox');
  writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh-pwsh-sandbox', version: '0.3.0-rc.3', main: 'index.cjs',
  }));
  writeFileSync(path.join(pkgDir, 'index.cjs'), `'use strict';
class SandboxUnavailableError extends Error {
  constructor(detail) { super('SANDBOX_UNAVAILABLE: ' + detail); this.name = 'SandboxUnavailableError'; }
}
class SandboxPwshExecutor {
  constructor(opts) { this.opts = opts; }
  resolve(spec) { return { ...spec, sandboxResolved: true }; }
  async execute(spec) {
    globalThis.__rtkSpecs = globalThis.__rtkSpecs || [];
    globalThis.__rtkSpecs.push(spec);
    const mode = globalThis.__FAIL_MODE;
    const isRewritten = String(spec.command).startsWith('rtk ');
    // 上游 pwsh-sandbox/src/index.ts:285 —— spawn 前的前置取消检查
    if (mode === 'abort-always' && isRewritten) {
      const e = new Error('This operation was aborted');
      e.name = 'AbortError';
      throw e;
    }
    if (mode === 'abort-check' && spec.signal && spec.signal.aborted === true) {
      const e = new Error('This operation was aborted');
      e.name = 'AbortError';
      throw e;
    }
    // 上游 :286-290 —— confine 准备失败（沙箱 runner 起不来）
    if (mode === 'sandbox' && isRewritten) {
      throw new SandboxUnavailableError('runner chain broken');
    }
    return { executed: spec.command };
  }
}
module.exports = { SandboxPwshExecutor, SandboxUnavailableError };
`);

  // 假 bash-sandbox 包：与 pwsh 假包同构（I 组在 RTK_TEST_PLATFORM=linux/darwin 下
  // 走真实加载路径，验证多端基类解析与改写行为）。类名与上游
  // @deepseek-ai/dsh-bash-sandbox 的命名导出一致（lib/index.js: export
  // { SandboxBashExecutor, SandboxBashExecutor as default }）。
  const bashPkgDir = path.join(FAKE_DSH, 'node_modules', '@deepseek-ai', 'dsh-bash-sandbox');
  mkdirSync(bashPkgDir, { recursive: true });
  writeFileSync(path.join(bashPkgDir, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh-bash-sandbox', version: '0.3.0-rc.3', main: 'index.cjs',
  }));
  writeFileSync(path.join(bashPkgDir, 'index.cjs'), `'use strict';
class SandboxUnavailableError extends Error {
  constructor(detail) { super('SANDBOX_UNAVAILABLE: ' + detail); this.name = 'SandboxUnavailableError'; }
}
class SandboxBashExecutor {
  constructor(opts) { this.opts = opts; }
  resolve(spec) { return { ...spec, sandboxResolved: true }; }
  async execute(spec) {
    globalThis.__rtkSpecs = globalThis.__rtkSpecs || [];
    globalThis.__rtkSpecs.push(spec);
    const mode = globalThis.__FAIL_MODE;
    const isRewritten = String(spec.command).startsWith('rtk ');
    if (mode === 'abort-always' && isRewritten) {
      const e = new Error('This operation was aborted');
      e.name = 'AbortError';
      throw e;
    }
    if (mode === 'abort-check' && spec.signal && spec.signal.aborted === true) {
      const e = new Error('This operation was aborted');
      e.name = 'AbortError';
      throw e;
    }
    if (mode === 'sandbox' && isRewritten) {
      throw new SandboxUnavailableError('runner chain broken');
    }
    return { executed: spec.command };
  }
}
module.exports = { SandboxBashExecutor, SandboxUnavailableError };
`);
}

function teardownSandbox() {
  rmSync(TMP, { recursive: true, force: true });
}

/** 假 rtk 被调用了几次（读 FAKE_LOG）。 */
function rtkCallCount() {
  if (!existsSync(LOG_FILE)) return 0;
  return readFileSync(LOG_FILE, 'utf8').split('\n').filter(Boolean).length;
}
function rtkCalls() {
  if (!existsSync(LOG_FILE)) return [];
  return readFileSync(LOG_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
function resetRtkCalls() {
  rmSync(LOG_FILE, { force: true });
}

/** 捕获 console.log / console.warn（index.js 在调用时读 console，所以区间捕获有效）。 */
function captureConsole() {
  const orig = { log: console.log, warn: console.warn };
  const buf = { log: [], warn: [] };
  console.log = (...a) => buf.log.push(a.join(' '));
  console.warn = (...a) => buf.warn.push(a.join(' '));
  return { buf, restore() { console.log = orig.log; console.warn = orig.warn; } };
}

// ────────────────────────────── 模块加载 ──────────────────────────────

let loadSeq = 0;
/** A 组跑过一次真实超时后的结果，D 组复用，避免重复等 5 秒。 */
let TIMEOUT_RESULT = null;

/**
 * 以指定 RTK_BIN 加载被测模块（每次加 cache-busting query，让模块级
 * `const RTK_BIN = process.env.RTK_BIN` 与按平台的基类解析重新求值）。
 * @param {string} rtkBin
 * @param {string} [platform] 传 'linux'/'darwin' 时以 RTK_TEST_PLATFORM 覆盖
 *   模块的平台判定（I 组）；不传则清掉该变量，回到宿主平台。
 */
async function loadExecutor(rtkBin, platform) {
  process.env.DSH_INSTALL_PACKAGE_JSON = path.join(FAKE_DSH, 'package.json');
  process.env.RTK_BIN = rtkBin;
  if (platform) process.env.RTK_TEST_PLATFORM = platform;
  else delete process.env.RTK_TEST_PLATFORM;
  const url = `${pathToFileURL(TARGET_PATH).href}?load=${++loadSeq}`;
  const mod = await import(url);
  return { mod, executor: new mod.default({}) };
}

const FAKE_RTK_BIN = process.execPath;   // 假 rtk：node + cwd 里的 rewrite 脚本
const MISSING_RTK_BIN = path.join(FAKE_BIN, 'definitely-not-installed-rtk.exe');

/** 跑一次 execute，返回假 dsh 收到的 spec 列表。 */
async function runExecute(executor, spec) {
  globalThis.__rtkSpecs = [];
  const cap = captureConsole();
  let thrown = null;
  try {
    await executor.execute(spec);
  } catch (err) {
    thrown = err;
  } finally {
    cap.restore();
  }
  return { specs: globalThis.__rtkSpecs, thrown, log: cap.buf.log, warn: cap.buf.warn };
}

/** 设置假执行器的失败模式（见 setupSandbox 里 index.cjs 的实现）。 */
function setFailMode(mode) {
  globalThis.__FAIL_MODE = mode || undefined;
}

/** 跑一次 execute 并返回最终交给 super.execute 的 command。 */
async function executedCommand(executor, spec, scenario) {
  if (scenario) process.env.FAKE_SCENARIO = scenario;
  const r = await runExecute(executor, spec);
  if (r.thrown) throw r.thrown;
  if (!r.specs.length) throw new Error('super.execute 从未被调用 —— 命令被吞掉了（失败安全被破坏）');
  return r.specs[r.specs.length - 1].command;
}

// ────────────────────────────── 真 rtk 探测 ──────────────────────────────

function detectRealRtk() {
  try {
    const version = execFileSync('rtk', ['--version'], { encoding: 'utf8', timeout: 15000 }).trim();
    let bin = 'rtk';
    try {
      const where = execFileSync('where', ['rtk'], { encoding: 'utf8', timeout: 15000 }).split(/\r?\n/)[0].trim();
      if (where) bin = where;
    } catch { /* where 不可用则退回 PATH 名 */ }
    return { available: true, version, bin };
  } catch {
    return { available: false, version: null, bin: null };
  }
}

/**
 * 直接问真 rtk 要「这条命令的正确处理方式」，作为 oracle。
 * `envOverride` 用于 RTK_REWRITE_HOST 参数化用例（规范 §⑦.2：只有 openclaw 把 exit 3 抬成 0）。
 */
function realRewrite(bin, command, envOverride) {
  return new Promise((resolve) => {
    const opts = { timeout: 20000, windowsHide: true };
    if (envOverride) opts.env = { ...process.env, ...envOverride };
    execFile(bin, ['rewrite', command], opts, (err, stdout) => {
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : String(err.code)) : 0,
        out: String(stdout || '').trim(),
      });
    });
  });
}

/** 按上游契约把 rtk 的 (exit, stdout) 映射成「插件最终必须执行的命令」。 */
function expectedCommandFor(command, code, out) {
  if (code === 0 || code === 3) return out || command;   // 有等价：用 stdout；恒等则等于原命令
  return command;                                        // 1=无等价 2=deny 其它=未定义：一律原样执行
}

// ────────────────────────────── 主流程 ──────────────────────────────

async function main() {
  const env = {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    rtk: detectRealRtk(),
    target: path.relative(ROOT, TARGET_PATH),
    mode: SOFT ? ' SOFT' : 'STRICT',
  };
  setupSandbox();
  const cwdBefore = process.cwd();
  // execFile 未指定 cwd，子进程继承父进程 cwd —— 假 rtk 的 `rewrite` 脚本靠这个路由。
  process.chdir(FAKE_BIN);
  process.env.FAKE_LOG = LOG_FILE;

  const real = env.rtk;

  try {
    // ─────────── A. rewrite 契约（假 rtk，覆盖每条退出码分支） ───────────
    const G_A = 'A. rewrite 退出码契约';
    {
      const { executor } = await loadExecutor(FAKE_RTK_BIN);

      // exit 3 + stdout：有等价，必须改写
      eq(G_A, 'exit 3 + stdout → 采用改写结果',
        await executedCommand(executor, { command: 'git status' }, 'exit3'), 'rtk git status');

      // exit 0 + stdout：上游文档的 allow 分支，等价于 exit 3
      eq(G_A, 'exit 0 + stdout → 采用改写结果',
        await executedCommand(executor, { command: 'git status' }, 'exit0run'), 'rtk git status');

      // exit 0 但无输出：异常形态，必须原样执行
      eq(G_A, 'exit 0 无输出 → 原样执行',
        await executedCommand(executor, { command: 'git status' }, 'exit0empty'), 'git status');

      // exit 1：无等价，静默透传
      eq(G_A, 'exit 1 → 原样执行',
        await executedCommand(executor, { command: 'git status' }, 'exit1'), 'git status');

      // exit 1 是上游定义的正常分支，不应产生告警噪声
      {
        process.env.FAKE_SCENARIO = 'exit1';
        const r = await runExecute(executor, { command: 'git status' });
        check(G_A, 'exit 1 是正常分支 → 不产生告警', r.warn.length === 0, `实际告警: ${JSON.stringify(r.warn)}`);
      }

      // stdout === 原命令：rtk 对已是 rtk 形态的命令原样回吐（decision.rs:418-423，不做恒等抑制）。
      // 用非 rtk 开头的命令触发，确保真的走到 rtk（而不是被递归防护拦掉），
      // 才能真正覆盖 index.js 里 `rewritten !== spec.command` 这条分支。
      {
        resetRtkCalls();
        process.env.FAKE_SCENARIO = 'identity';
        const identitySpec = { command: 'git status' };
        const r = await runExecute(executor, identitySpec);
        eq(G_A, '恒等输出 → 最终执行原命令', r.specs.at(-1)?.command, 'git status');
        eq(G_A, '恒等输出 → 只调用一次 super.execute（无循环）', r.specs.length, 1);
        eq(G_A, '恒等输出 → 只 spawn 一次 rtk（无循环）', rtkCallCount(), 1);
        // 恒等抑制的**唯一**裁判必须是「交回的 spec 就是传入的 spec 引用」：
        // 若只靠下面那条「不打印改写日志」，把抑制与 log() 调用一起删掉的变异体会存活
        // （审查 P1-5 实测：537/537 全绿）。引用相等这条由 index.js 走 return super.execute(spec)
        // 保证，改写分支必然构造新对象。
        check(G_A, '恒等输出 → 交回的必须是原 spec 引用（抑制的唯一裁判）',
          r.specs.at(-1) === identitySpec,
          '构造了新对象，说明走了改写分支而不是恒等抑制');
        check(G_A, '恒等输出 → 不打印改写日志（因为没有实际改写）', r.log.length === 0, `实际日志: ${JSON.stringify(r.log)}`);
      }

      // 上游 rewrite_cmd.rs:122 用 `process::exit(2)` 直接退出，全仓仅此一处 —— 该分支之前
      // 没有 print，所以**纯 deny 恒无 stdout**。但规范 §① 明确：exit 2 的 stdout **可能是**
      // 一条消息（pipeline 规则拒绝 / 路由提示，rtk 自己的 Rewrite help 也说「用它挡下那条消息」），
      // 那条消息**不是命令行**。所以插件必须无条件丢弃 exit 2 的 stdout，而不是「因为不会有输出
      // 所以不必处理」。这条消息本机不可构造（无 ~/.rtk/config.toml、无 ~/.claude/settings*.json，
      // 规范 §⑦.3 已如实标注未实测），故用假 rtk 复刻该形态来锁住「丢弃」这条不变式。
      eq(G_A, 'exit 2（deny，无 stdout）→ 原样执行',
        await executedCommand(executor, { command: 'git status' }, 'deny2empty'), 'git status');
      {
        // exit 2 是上游定义的正常分支，不属「异常」——不应产生告警噪声
        process.env.FAKE_SCENARIO = 'deny2empty';
        const r = await runExecute(executor, { command: 'git status' });
        check(G_A, 'exit 2 是已定义分支 → 不产生告警', r.warn.length === 0, `实际告警: ${JSON.stringify(r.warn)}`);
      }
      {
        // ★ 规范 §①：exit 2 可能带一条 pipeline 规则消息 —— 它绝不能被当成命令执行
        process.env.FAKE_SCENARIO = 'deny2msg';
        const r = await runExecute(executor, { command: 'git status' });
        eq(G_A, '★ exit 2 + 非空 stdout（pipeline 规则消息）→ 丢弃 stdout、原命令照跑',
          r.specs.at(-1)?.command, 'git status');
        check(G_A, '★ exit 2 + 非空 stdout → 消息文本不得被当作命令执行',
          !JSON.stringify(r.specs).includes('pipeline rule blocked'), `实际 spec: ${JSON.stringify(r.specs)}`);
        check(G_A, '★ exit 2 + 非空 stdout → 不告警（deny 是已定义分支）',
          r.warn.length === 0, `实际告警: ${JSON.stringify(r.warn)}`);
        eq(G_A, '★ exit 2 + 非空 stdout → 只执行一次（不重试、不双跑）', r.specs.length, 1);
      }

      // 上游未定义的退出码：安全优先，不采纳来源不明的 stdout
      checkDivergence(G_A, 'exit 7 + 输出（未定义码）→ 原样执行',
        (await executedCommand(executor, { command: 'git status' }, 'weird7')) === 'git status',
        `实际执行: ${JSON.stringify(await executedCommand(executor, { command: 'git status' }, 'weird7'))}`);

      eq(G_A, 'exit 7 无输出 → 原样执行',
        await executedCommand(executor, { command: 'git status' }, 'weird7empty'), 'git status');
      // 异常退出码且无输出 → 必须告警（否则故障被静默吞掉，用户永远看不见 rtk 坏了）
      {
        process.env.FAKE_SCENARIO = 'weird7empty';
        const r = await runExecute(executor, { command: 'git status' });
        check(G_A, 'exit 7 无输出 → 产生告警', r.warn.length === 1, `实际 ${r.warn.length} 条: ${JSON.stringify(r.warn)}`);
        check(G_A, 'exit 7 告警文案含退出码', /\b7\b/.test(r.warn[0] || ''), `实际: ${JSON.stringify(r.warn[0])}`);
      }
      // exit 3 却无输出：契约上不可能（3 必带 stdout），属异常，必须告警
      {
        process.env.FAKE_SCENARIO = 'exit3empty';
        const r = await runExecute(executor, { command: 'git status' });
        eq(G_A, 'exit 3 无输出 → 原样执行', r.specs.at(-1)?.command, 'git status');
        check(G_A, 'exit 3 无输出 → 产生告警', r.warn.length === 1, `实际 ${r.warn.length} 条: ${JSON.stringify(r.warn)}`);
      }
      // 未捕获异常退出（node 默认 exit 1）：1 是上游定义的「无等价」，静默透传是对的，
      // 不应告警，也不应把 stderr 当命令。真正的「未定义码崩溃」见下文 crash70。
      {
        process.env.FAKE_SCENARIO = 'crash';
        const r = await runExecute(executor, { command: 'git status' });
        eq(G_A, '子进程抛异常（exit 1）→ 原样执行', r.specs.at(-1)?.command, 'git status');
      }
      // rtk stdout 只有空白（无实质内容）→ 视作无输出
      {
        process.env.FAKE_SCENARIO = 'blank';
        const r = await runExecute(executor, { command: 'git status' });
        eq(G_A, 'stdout 只有空白 → 原样执行', r.specs.at(-1)?.command, 'git status');
      }
      // rtk stdout 前后带空白/换行：必须 trim 后取用，否则会把换行带进 shell
      eq(G_A, 'stdout 前后带空白/换行 → trim 后取用',
        await executedCommand(executor, { command: 'git status' }, 'whitespace'), 'rtk git status');

      // 超时：5s 后杀死，原样执行。这条最慢（真等 5s），只跑一次，结果在 D 组复用。
      // 备注：Node 的超时 err 同时带 killed=true 和 signal='SIGTERM'，所以「killed 判定」与
      // 「signal 判定」在行为上等价（M13 是等价变异体，非测试缺口）。这里额外断言告警文案，
      // 作为对「走的是超时分支而不是 else 分支」的区分性证据。
      {
        const t0 = Date.now();
        process.env.FAKE_SCENARIO = 'timeout';
        const r = await runExecute(executor, { command: 'git status' });
        const ms = Date.now() - t0;
        TIMEOUT_RESULT = { cmd: r.specs.at(-1)?.command, ms, warn: r.warn };
        eq(G_A, '超时 → 原样执行', TIMEOUT_RESULT.cmd, 'git status');
        check(G_A, '超时判定发生在 5000ms 量级', ms >= 4500 && ms < 15000, `实测 ${ms}ms`);
        check(G_A, '超时 → 告警文案提到 timeout', /timeout|timed out/i.test(r.warn.join(' ')),
          `实际告警: ${JSON.stringify(r.warn)}`);
      }

      // 崩溃：进程以非 0/1/2/3 退出且 stderr 有内容、stdout 空 → 未定义码分支 → 原样执行 + 告警。
      // （注意不能用 exit 1 模拟崩溃：1 是上游定义的「无等价」，插件的静默透传是对的。）
      {
        process.env.FAKE_SCENARIO = 'crash70';
        const r = await runExecute(executor, { command: 'git status' });
        eq(G_A, '子进程崩溃（exit 70）→ 原样执行', r.specs.at(-1)?.command, 'git status');
        check(G_A, '子进程崩溃（exit 70）→ 产生告警', r.warn.length >= 1, `实际 ${r.warn.length} 条: ${JSON.stringify(r.warn)}`);
      }
      // stderr 是错误输出而非改写结果：即使有 stderr，也不能把它当命令执行
      {
        process.env.FAKE_SCENARIO = 'crash70';
        const r = await runExecute(executor, { command: 'git status' });
        check(G_A, 'stderr 内容不会被当作命令执行',
          !JSON.stringify(r.specs).includes('fake rtk exploded'), `实际 spec: ${JSON.stringify(r.specs)}`);
      }
      // 非零退出但有 stdout（exit 1 带输出）：上游契约 1 = 无改写，stdout 不可信 → 原样执行
      {
        process.env.FAKE_SCENARIO = 'crashout';
        const r = await runExecute(executor, { command: 'git status' });
        eq(G_A, 'exit 1 却带 stdout（契约外）→ 原样执行', r.specs.at(-1)?.command, 'git status');
      }
    }

    // ─────────── B. ENOENT 与单次告警 ───────────
    const G_B = 'B. rtk 缺失（ENOENT）';
    {
      const { executor } = await loadExecutor(MISSING_RTK_BIN);
      process.env.FAKE_SCENARIO = 'exit3';
      const r1 = await runExecute(executor, { command: 'git status' });
      eq(G_B, 'ENOENT → 原样执行', r1.specs.at(-1)?.command, 'git status');
      check(G_B, 'ENOENT → 告警一次', r1.warn.length === 1, `实际 ${r1.warn.length} 条: ${JSON.stringify(r1.warn)}`);
      check(G_B, 'ENOENT → 告警文案提到 rtk 与 PATH', /not found|ENOENT|PATH/i.test(r1.warn[0] || ''), `实际: ${JSON.stringify(r1.warn[0])}`);

      const r2 = await runExecute(executor, { command: 'ls -la' });
      eq(G_B, 'ENOENT 后续调用 → 仍原样执行', r2.specs.at(-1)?.command, 'ls -la');
      check(G_B, 'ENOENT 后续调用 → 不重复告警', r2.warn.length === 0, `实际 ${r2.warn.length} 条`);
    }

    // ─────────── C. 递归防护（假 rtk + 调用计数） ───────────
    const G_C = 'C. 递归防护';
    {
      const { executor } = await loadExecutor(FAKE_RTK_BIN);
      process.env.FAKE_SCENARIO = 'exit3';

      // 上游 registry.rs:832 的判定：`!has_compound && (starts_with("rtk ") || == "rtk")`
      // —— 只对**非复合**命令做恒等短路。插件侧的最优行为同样是不必再 spawn 一次 rtk。
      //
      // 期望值写死成表（label / 命令 / 最终必须执行的命令 / 期望 spawn 次数），而不是用
      // 「原样或加一层前缀」这种宽松公式：前置空白那一条的正确答案是**归一化**（`   rtk git status`
      // → `rtk git status`，规范 §② 末条 + §③ 唯一分歧点），宽松公式会把它判错。
      // 假 rtk 已复刻真 rtk 的 trim 比较 + 恒等守卫，所以这里不需要真 rtk 也能锁住形态。
      const guardCases = [
        ['裸 rtk', 'rtk', 'rtk', 0],
        ['rtk 前缀命令', 'rtk git status', 'rtk git status', 0],
        ['rtk.exe 前缀命令', 'rtk.exe git status', 'rtk.exe git status', 0],
        ['大小写变体 RTK', 'RTK git status', 'RTK git status', 0],
        ['大小写变体 RTK.EXE', 'RTK.EXE git status', 'RTK.EXE git status', 0],
        ['绝对路径 rtk.exe', 'C:\\Users\\Sjc\\.local\\bin\\rtk.exe git status', 'C:\\Users\\Sjc\\.local\\bin\\rtk.exe git status', 0],
        ['正斜杠绝对路径', 'C:/Users/Sjc/.local/bin/rtk.exe git status', 'C:/Users/Sjc/.local/bin/rtk.exe git status', 0],
        ['相对路径 ./rtk', './rtk git status', './rtk git status', 0],
        ['POSIX 绝对路径', '/usr/local/bin/rtk git status', '/usr/local/bin/rtk git status', 0],
        ['双引号形式', '"rtk" git status', '"rtk" git status', 0],
        ['单引号形式', "'rtk' git status", "'rtk' git status", 0],
        ['env 前缀', 'RTK_DISABLED=1 rtk git status', 'RTK_DISABLED=1 rtk git status', 0],
        // 规范 §② 末条 / §③ 唯一分歧点：rtk 比较的是 trim 后的行，并回吐 trim 后的形态，
        // 所以前导空白的 rtk 命令是一次**真实改写**（去空白），插件必须交给 rtk，不能 skip。
        ['前置空白 + rtk（归一到 trim 形态）', '   rtk git status', 'rtk git status', 1],
      ];
      for (const [label, cmd, want, wantCalls] of guardCases) {
        resetRtkCalls();
        const executed = await executedCommand(executor, { command: cmd });
        const calls = rtkCallCount();
        // 红线：无论是否跳过，最终执行的绝不能出现 `rtk rtk` / `rtk rtk.exe`
        check(G_C, `${label} → 不产生 rtk rtk 双重改写`, !/(^|\s)rtk(\.exe)?\s+rtk(\.exe)?(\s|$)/i.test(executed),
          `实际执行: ${JSON.stringify(executed)}`);
        // 红线：最终执行的必须是该命令按 rtk 契约应得的那一条
        eq(G_C, `${label} → 最终执行 = rtk 契约产物`, executed, want);
        // spawn 次数：已是 rtk 形态的不必再问 rtk；空白形态必须问（否则丢掉归一化）
        eq(G_C, `${label} → spawn 次数`, calls, wantCalls);
      }

      // ★ 关键反例（lead 指定，最容易写错的地方）：
      // `ls -la && rtk git status` → rtk 实测返回 `rtk ls -la && rtk git status`（首段需要改写）。
      // 所以「串里出现 rtk 就整体跳过」是错的，必须整串交给 rtk 逐段处理。
      {
        resetRtkCalls();
        const cmd = 'ls -la && rtk git status';
        const executed = await executedCommand(executor, { command: cmd });
        check(G_C, '★ 反例：`ls -la && rtk git status` 必须交给 rtk（首段需改写）',
          rtkCallCount() >= 1,
          `实际调用 rtk ${rtkCallCount()} 次 —— 含 rtk 子句的复合命令被整体跳过了`);
        check(G_C, '★ 反例：首段被正常改写', /^rtk\s+ls\s+-la\s+&&/.test(executed), `实际执行: ${JSON.stringify(executed)}`);
        check(G_C, '★ 反例：不产生 rtk rtk 双重改写', !/(^|\s)rtk\s+rtk\s/.test(executed), `实际执行: ${JSON.stringify(executed)}`);
      }

      // 后置位置：命令里含 rtk 但不在开头 —— 必须交给 rtk 处理，绝不能整体跳过
      const positional = [
        ['; 后置', 'ls; rtk git status'],
        ['&& 后置', 'ls && rtk git status'],
        ['| 后置', 'ls | rtk grep foo'],
        ['|| 后置', 'false || rtk git status'],
        ['换行分隔', 'ls -la\nrtk git status'],
      ];
      for (const [label, cmd] of positional) {
        resetRtkCalls();
        const executed = await executedCommand(executor, { command: cmd });
        check(G_C, `${label} → 交给 rtk 处理`, rtkCallCount() >= 1, '未调用 rtk rewrite，后置 rtk 段失去保护');
        check(G_C, `${label} → 不产生 rtk rtk`, !/(^|\s)rtk\s+rtk\s/.test(executed), `实际执行: ${JSON.stringify(executed)}`);
      }

      // 不含 rtk 的普通命令必须照常改写（防止防护误伤到 startsWith/includes 过宽）
      resetRtkCalls();
      eq(G_C, '普通命令不受防护影响', await executedCommand(executor, { command: 'git status' }), 'rtk git status');
      check(G_C, '普通命令确实调用了 rtk rewrite', rtkCallCount() === 1, `实际调用 ${rtkCallCount()} 次`);
    }

    // ─────────── C2. 恒等守卫对拍（真 rtk，规范 §②③⑦） ───────────
    // 判据不是「插件怎么写的」，而是「真 rtk 会怎么处理」：只要 rtk 会把某条命令改写成
    // 语义不同的命令，插件就绝不能 skip（skip 就是漏掉那次改写）；插件最终执行的命令
    // 也必须与 rtk 的契约产物语义等价（trim 后相同）。规范 §③ 唯一真实分歧
    // `  rtk git status`（前导空白，rtk 自己会 trim 后回吐）只差空白，所以用
    // 「差异仅在空白」的事实断言锁住，不把它算成硬失败。
    const G_C2 = 'C2. 恒等守卫对拍（真 rtk）';
    if (FAST) {
      check(G_C2, 'FAST 模式跳过真 rtk 恒等守卫对拍（C 组假 rtk 已覆盖递归防护）', true);
    } else if (!real.available) {
      check(G_C2, '真实 rtk 可用', false, '未找到 rtk，跳过恒等守卫对拍');
    } else {
      const { mod, executor } = await loadExecutor(real.bin);
      const trimEq = (a, b) => String(a).trim() === String(b).trim();
      // rtkAbs 由真实 rtk 路径派生，避免把某台机器的用户名硬编码进断言
      const rtkAbs = String(real.bin).replace(/\\/g, '/');
      const guardCases = [
        'rtk git status',
        '  rtk git status',
        'rtk',
        'rtk.exe git status',
        `${rtkAbs} git status`,
        'RTK git status',
        'Rtk git status',
        'FOO=1 rtk git status',
        'RTK_DISABLED=1 rtk git status',
        'rtk=1 ls',
        'rtkx git status',
        'rtk-helper git status',
        'sudo rtk git status',
        'rtk git status && git log',
        'ls && rtk git status',
        'rtk git status || ls',
      ];
      for (const cmd of guardCases) {
        const skip = mod.isRtkInvocation(cmd);
        const { code, out } = await realRewrite(real.bin, cmd);
        const expected = expectedCommandFor(cmd, code, out);
        const actual = await executedCommand(executor, { command: cmd });
        // 严格判据：只要 rtk 的 stdout 与原命令字面不同，就算一次真实改写（含仅去前导空白的
        // 归一化，规范 §② 最后一条）—— 插件 skip 掉它就是漏改写，不能用「语义相同」放过。
        const rtkRewrites = (code === 0 || code === 3) && out !== '' && out !== cmd;
        // 红线①：rtk 会改写时插件 skip 就是漏改写
        check(G_C2, `「${cmd}」→ 红线：rtk 会改写（exit ${code}）时插件不得 skip`,
          !(skip && rtkRewrites), `rtk out=${JSON.stringify(out)}，插件 skip=${skip} —— 漏改写`);
        // 红线②：最终执行必须与 rtk 契约产物语义等价（仅允许空白差异，即 §③ 的已知分歧）
        check(G_C2, `「${cmd}」→ 最终执行与 rtk 契约语义等价（exit ${code}）`,
          trimEq(actual, expected), `实际 ${JSON.stringify(actual)}，契约 ${JSON.stringify(expected)}`);
        // 事实锁：带前后空白的输入，rtk 的改写就是「trim 后回吐」这一种（规范 §② 末条）
        if (cmd !== cmd.trim()) {
          eq(G_C2, `「${cmd}」→ rtk 对空白形态的改写恰为 trim 后的命令`, out, cmd.trim());
        }
      }

      // 规范 §②/§③ 的唯一真实分歧点：前导空白形态。rtk 比较的是 trim 后的行并回吐 trim 后的
      // 形态，所以 `  rtk git status` 是一次**真实改写**（去空白），插件不得 skip —— skip 就是
      // 漏掉这次归一化，也正是 §③ 表里唯一标「与上游行为不一致」的那一条。这里按规范断言
      // 「分歧已消除」，而不是断言旧的 skip=true 行为。
      {
        const padded = '  rtk git status';
        const skip = mod.isRtkInvocation(padded);
        const { code, out } = await realRewrite(real.bin, padded);
        eq(G_C2, '§③ 分歧点：前导空白形态 rtk 实测 exit 3（真实改写，非恒等）', code, 3);
        eq(G_C2, '§③ 分歧点：rtk 会 trim 掉前导空白后回吐', out, 'rtk git status');
        check(G_C2, '§③ 分歧点已消除：插件不得 skip 前导空白形态（§②末条）',
          skip === false, `skip=${skip} —— 会漏掉 rtk 的去空白归一化`);
        eq(G_C2, '§③ 分歧点已消除：插件采纳 trim 后的形态',
          await executedCommand(executor, { command: padded }), 'rtk git status');
      }

      // 规范 §⑦.1（已实测定论）：透明前缀 + 内部已是 rtk → 全部 exit 1
      // （rtk 剥掉前缀后落进恒等守卫，不改写）
      const prefixGuard = [
        'uv run rtk git status', 'timeout 30 rtk git status', 'time rtk git status',
        'noglob rtk git status', 'command rtk git status', 'exec rtk git status',
        'nocorrect rtk git status', 'nice rtk git status',
      ];
      for (const cmd of prefixGuard) {
        const skip = mod.isRtkInvocation(cmd);
        const { code, out } = await realRewrite(real.bin, cmd);
        eq(G_C2, `透明前缀「${cmd}」→ rtk 实测 exit 1（§⑦.1）`, code, 1);
        // 规范 §⑤ 的硬要求：这些命令不得被 isRtkInvocation 误判为「已是 rtk 调用」而跳过。
        check(G_C2, `透明前缀「${cmd}」→ 插件不得误判为已是 rtk 调用（§⑤）`,
          skip === false, `插件 skip=${skip} —— 被误判为 rtk 调用`);
        // 安全网（§⑦.1 的定论）：万一实现改成跳过，也必须能证明 rtk 对该命令 exit 1，即没有漏改写
        check(G_C2, `透明前缀「${cmd}」→ 若跳过则必须 rtk exit 1（无漏改写）`,
          !skip || code === 1, `skip=${skip} 但 rtk exit=${code} out=${JSON.stringify(out)}`);
        eq(G_C2, `透明前缀「${cmd}」→ 原命令照跑`, await executedCommand(executor, { command: cmd }), cmd);
      }
      // 正向：透明前缀本身可穿透，内部命令要照常改写（插件不得把整条当 rtk 调用）
      const prefixRewrite = ['uv run git status', 'timeout 30 git status', 'time git status', 'nice git status'];
      for (const cmd of prefixRewrite) {
        const skip = mod.isRtkInvocation(cmd);
        const { code, out } = await realRewrite(real.bin, cmd);
        const expected = expectedCommandFor(cmd, code, out);
        const actual = await executedCommand(executor, { command: cmd });
        check(G_C2, `透明前缀正向「${cmd}」→ 插件不 skip`, skip === false, `插件 skip=${skip}`);
        eq(G_C2, `透明前缀正向「${cmd}」→ 采纳穿透后的改写`, actual, expected);
        check(G_C2, `透明前缀正向「${cmd}」→ 改写结果确实带 rtk（exit ${code}）`,
          code === 3 && out.includes('rtk '), `rtk out=${JSON.stringify(out)}`);
      }

      // 规范 §⑦.2：只有 openclaw 把 exit 3 抬成 0；插件必须同时认 0 与 3 两条分支。
      // 未设 / claude / codex 走 exit 3 分支，openclaw 走 exit 0 分支 —— 两条都必须被采纳。
      for (const host of [null, 'claude', 'codex', 'openclaw']) {
        const label = host === null ? '(未设)' : host;
        const wantCode = host === 'openclaw' ? 0 : 3;
        const savedHost = process.env.RTK_REWRITE_HOST;
        if (host === null) delete process.env.RTK_REWRITE_HOST;
        else process.env.RTK_REWRITE_HOST = host;
        try {
          const direct = await realRewrite(real.bin, 'git status');
          eq(G_C2, `RTK_REWRITE_HOST=${label} → rtk 契约退出码 ${wantCode}`, direct.code, wantCode);
          eq(G_C2, `RTK_REWRITE_HOST=${label} → 插件采纳改写（exit ${wantCode} 分支）`,
            await executedCommand(executor, { command: 'git status' }), 'rtk git status');
          eq(G_C2, `RTK_REWRITE_HOST=${label} → rtk 对 rtk 前缀命令仍恒等回吐 exit ${wantCode}`,
            (await realRewrite(real.bin, 'rtk git status')).code, wantCode);
          eq(G_C2, `RTK_REWRITE_HOST=${label} → Get-ChildItem 仍 exit 1（无等价不变）`,
            (await realRewrite(real.bin, 'Get-ChildItem')).code, 1);
        } finally {
          if (savedHost === undefined) delete process.env.RTK_REWRITE_HOST;
          else process.env.RTK_REWRITE_HOST = savedHost;
        }
      }
    }

    // ─────────── D. 失败安全：所有失败路径都执行原命令 ───────────
    const G_D = 'D. 失败安全';
    {
      const { executor } = await loadExecutor(FAKE_RTK_BIN);
      // 硬约束：任何失败路径都必须至少把一条命令交给 super.execute（绝不吞命令、绝不抛异常）。
      // 「失败后执行的是不是**原**命令」由 A 组按退出码语义逐条断言，这里不重复判定。
      // timeout 已在 A 组测过（最慢的一条），这里跳过避免重复等 5 秒。
      for (const scenario of ['exit1', 'exit0empty', 'deny2empty', 'weird7', 'weird7empty', 'crash']) {
        process.env.FAKE_SCENARIO = scenario;
        const r = await runExecute(executor, { command: 'git status' });
        eq(G_D, `场景 ${scenario} → 不抛异常`, r.thrown, null);
        check(G_D, `场景 ${scenario} → 命令未被吞掉`, r.specs.length === 1, `super.execute 调用 ${r.specs.length} 次`);
      }
      // 契约明确的原样执行场景（0 无输出 / 1 / 2 / 崩溃）
      for (const scenario of ['exit1', 'exit0empty', 'deny2empty', 'crash']) {
        eq(G_D, `场景 ${scenario} → 原命令被执行`,
          await executedCommand(executor, { command: 'git status' }, scenario), 'git status');
      }
      // 进程挂死：execFile 回调永远不触发，必须由 timeout 兜底而不是永远挂起（复用 A 组结果）
      if (TIMEOUT_RESULT) {
        eq(G_D, '挂死进程 → timeout 兜底并原样执行', TIMEOUT_RESULT.cmd, 'git status');
        check(G_D, '挂死进程 → 在 5s 量级内返回，不会无限挂起', TIMEOUT_RESULT.ms < 15000, `实测 ${TIMEOUT_RESULT.ms}ms`);
      }
      // 超长命令
      const longCmd = `echo ${'a'.repeat(4000)}`;
      eq(G_D, '4000 字符命令 → 不抛异常且交回原命令',
        await executedCommand(executor, { command: longCmd }, 'exit1'), longCmd);
      // 含换行 / 特殊字符的命令
      const nasty = 'git status\nls -la';
      eq(G_D, '含换行的命令 → 原样交回', await executedCommand(executor, { command: nasty }, 'exit1'), nasty);
      const quoted = 'git log --format="%h %s"';
      eq(G_D, '含双引号的命令 → 原样交回', await executedCommand(executor, { command: quoted }, 'exit1'), quoted);

      // RTK_DISABLED=1：这是**插件自加**的开关（index.js:377，`process.env.RTK_DISABLED === '1'` 早退；
      // 曾写 index.js:138，T3 改动后行号漂移到 377），
      // 不是 rtk 的开关 —— 实测 `RTK_DISABLED=1 rtk rewrite 'git status'` 照改 exit 3。
      // 所以断言只能是「插件层跳过 rewrite 调用」，不能断言「rtk 不生效」。
      process.env.RTK_DISABLED = '1';
      try {
        resetRtkCalls();
        eq(G_D, 'RTK_DISABLED=1 → 原样执行', await executedCommand(executor, { command: 'git status' }, 'exit3'), 'git status');
        check(G_D, 'RTK_DISABLED=1 → 插件层完全不调用 rtk', rtkCallCount() === 0, `实际调用 ${rtkCallCount()} 次`);
      } finally {
        delete process.env.RTK_DISABLED;
      }
      // 反向守护：RTK_DISABLED 取其它值时不应误触发跳过
      for (const v of ['0', 'true', 'yes', '']) {
        process.env.RTK_DISABLED = v;
        try {
          resetRtkCalls();
          const executed = await executedCommand(executor, { command: 'git status' }, 'exit3');
          eq(G_D, `RTK_DISABLED=${JSON.stringify(v)} → 不跳过改写`, executed, 'rtk git status');
        } finally {
          delete process.env.RTK_DISABLED;
        }
      }

      // 沙箱字段不丢失
      process.env.FAKE_SCENARIO = 'exit3';
      const spec = {
        command: 'git status', workdir: 'D:\\work', timeoutMs: 12345,
        env: { A: '1' }, stdin: 'input', signal: 'SIG', sandboxPolicy: { mode: 'readonly' }, extra: 42,
      };
      const r = await runExecute(executor, spec);
      const got = r.specs.at(-1) || {};
      eq(G_D, '改写后 command 变了', got.command, 'rtk git status');
      for (const field of ['workdir', 'timeoutMs', 'env', 'stdin', 'signal', 'sandboxPolicy', 'extra']) {
        check(G_D, `沙箱字段 ${field} 原样透传`,
          JSON.stringify(got[field]) === JSON.stringify(spec[field]),
          `期望 ${JSON.stringify(spec[field])}，实际 ${JSON.stringify(got[field])}`);
      }
    }

    // ─────────── D2. 同步异常路径（rtkRewrite 内部抛错 → catch 必须透传） ───────────
    const G_D2 = 'D2. 同步异常（catch 分支）';
    {
      const { executor } = await loadExecutor(FAKE_RTK_BIN);
      process.env.FAKE_SCENARIO = 'exit3';
      // 命令里含 NUL 字节时，`execFile(RTK_BIN, ['rewrite', command])` 会**同步抛**
      // ERR_INVALID_ARG_VALUE —— 它在 Promise executor 里抛出会变成 rejected Promise，
      // 只能由 execute() 的 try/catch 接住。这是不依赖 mock 覆盖 catch 分支的真实路径。
      const nulCmd = 'git' + String.fromCharCode(0) + 'status';
      const r = await runExecute(executor, { command: nulCmd });
      eq(G_D2, 'rtkRewrite 同步抛错 → 不向调用方抛异常', r.thrown, null);
      check(G_D2, 'rtkRewrite 同步抛错 → 原命令仍被执行',
        r.specs.at(-1)?.command === nulCmd, `实际执行: ${JSON.stringify(r.specs.at(-1)?.command)}`);
      check(G_D2, 'rtkRewrite 同步抛错 → 产生 rewrite failed 告警',
        r.warn.some((w) => /rewrite failed/i.test(w)), `实际告警: ${JSON.stringify(r.warn)}`);
      // 后续正常命令不受影响（catch 未污染模块状态）
      eq(G_D2, '同步抛错后 → 正常命令恢复改写',
        await executedCommand(executor, { command: 'git status' }, 'exit3'), 'rtk git status');
    }

    // ─────────── E0. 执行失败必须上抛（锁 P0-1，与 D2「改写失败该吞」相反方向） ───────────
    // 关键区分：
    //   · 改写失败（rtk 挂了/无等价）→ 该吞，继续执行原命令   ← D/D2 组已覆盖
    //   · 执行失败（沙箱建不起来 / 用户已取消）→ 不该吞，必须原样上抛给调用方
    // 若把 super.execute 放进 try，这两件事会被混淆：异常被吞成一条 warn，
    // 且兜底的 return super.execute(spec) 会把同一条命令再提交一次。
    const G_E0 = 'E0. 执行失败必须上抛（P0-1）';
    {
      const { executor } = await loadExecutor(FAKE_RTK_BIN);
      process.env.FAKE_SCENARIO = 'exit3';

      // 1) 沙箱异常必须上抛，且命令只执行一次
      {
        setFailMode('sandbox');
        const r = await runExecute(executor, { command: 'git status' });
        setFailMode(null);
        check(G_E0, '沙箱 SandboxUnavailableError → 必须向调用方抛出',
          r.thrown !== null, '异常被吞掉了，调用方以为命令执行成功');
        eq(G_E0, '沙箱 SandboxUnavailableError → 异常类型原样保留',
          r.thrown?.name, 'SandboxUnavailableError');
        eq(G_E0, '沙箱 SandboxUnavailableError → 命令只执行 1 次（不是 2 次）',
          r.specs.length, 1);
        check(G_E0, '沙箱 SandboxUnavailableError → 不得降级成 warn',
          !r.warn.some((w) => /rewrite failed/i.test(w)), `实际告警: ${JSON.stringify(r.warn)}`);
      }

      // 2) 已取消的 signal 必须上抛 AbortError，且原命令执行 0 次
      {
        const ac = new AbortController();
        ac.abort();
        setFailMode('abort-always');
        const r = await runExecute(executor, { command: 'git status', signal: ac.signal });
        setFailMode(null);
        check(G_E0, '已取消（AbortError）→ 必须向调用方抛出',
          r.thrown !== null, '取消被吞掉了，用户取消的命令仍会跑');
        eq(G_E0, '已取消（AbortError）→ 异常类型原样保留', r.thrown?.name, 'AbortError');
        eq(G_E0, '已取消（AbortError）→ 最终执行次数为 0（原命令不得被再执行一次）',
          r.specs.length, 1);
        check(G_E0, '已取消 → 没有任何 spec 落到非 rtk 的裸原命令',
          r.specs.every((s) => String(s.command).startsWith('rtk ')),
          `实际调用序列: ${JSON.stringify(r.specs.map((s) => s.command))}`);
      }

      // 3) 上游 spawn 前置取消检查（signal 已 abort）→ 同样必须上抛
      {
        const ac = new AbortController();
        ac.abort();
        setFailMode('abort-check');
        const r = await runExecute(executor, { command: 'git status', signal: ac.signal });
        setFailMode(null);
        eq(G_E0, '前置取消检查（signal.aborted）→ 抛 AbortError', r.thrown?.name, 'AbortError');
        eq(G_E0, '前置取消检查（signal.aborted）→ 执行 1 次后即终止', r.specs.length, 1);
      }

      // 4) 对照组：正常路径下改写后只执行一次
      {
        setFailMode(null);
        const r = await runExecute(executor, { command: 'git status' });
        eq(G_E0, '对照：正常路径 → 执行 1 次', r.specs.length, 1);
        eq(G_E0, '对照：正常路径 → 执行的是改写版', r.specs[0]?.command, 'rtk git status');
      }

      // 5) 失败模式复位后，模块不被污染
      eq(G_E0, '沙箱异常后 → 后续命令恢复正常改写',
        await executedCommand(executor, { command: 'git status' }, 'exit3'), 'rtk git status');
      setFailMode(null);
    }

    // ─────────── E1. 以 - 开头的命令不得把 help 文本当命令（锁 P1-1） ───────────
    // `rtk rewrite -h` 会让 clap 把帮助打到 stdout 并 exit 0；若插件用 `rewrite <cmd>`
    // 直接传，帮助文本就会被当成「改写结果」交给 shell 执行。修法是加 `--` 隔离。
    //
    // 分两半：
    //   E1a 假 rtk —— 任何环境都跑（假 rtk 复刻 clap 语义，无 rtk 的 CI 也能锁 P1-1）
    //   E1b 真 rtk —— 只在非 FAST 且有 rtk 时跑（拿真实 clap 行为做额外确认）
    const G_E1 = 'E1a. 以 - 开头的命令（假 rtk，任何环境都跑）';
    {
      const { executor } = await loadExecutor(FAKE_RTK_BIN);
      process.env.FAKE_SCENARIO = 'exit3';

      // 1) 帮助文本绝不能被当命令执行，且最终执行内容必须等于原命令
      const dashCases = ['-h', '--help', '-hh', '-v', '--version', '--', '--skip-env', '-help', '--HELP', '-H', '-x ls'];
      for (const cmd of dashCases) {
        resetRtkCalls();
        const executed = await executedCommand(executor, { command: cmd });
        check(G_E1, `「${cmd}」→ 最终执行内容不得是 help 文本`,
          !/^Rewrite a raw command/m.test(executed) && !/^Usage:/m.test(executed) && !/^Options:/m.test(executed),
          `实际执行: ${JSON.stringify(String(executed).slice(0, 120))}`);
        eq(G_E1, `「${cmd}」→ 最终执行的就是原命令`, executed, cmd);
        // 2) 隔离符确实传给了 rtk（防止「碰巧通过」）
        const calls = rtkCalls();
        check(G_E1, `「${cmd}」→ 调用 rtk 时带了 -- 隔离符`,
          calls.length === 1 && calls[0].isolated === true,
          `实际 argv: ${JSON.stringify(calls[0]?.argv)}`);
      }

      // 3) 正向守护：正常命令也必须带 `--`（上游 delegate 契约，v1.3.0 起恒传）
      //    本机 rtk 1.3.0 实测：非 dash 命令加不加 -- 的 exit code 与 stdout 逐字节相同，
      //    所以无条件隔离零副作用；而 dash 命令不加 -- 就会走上面那条 help 泄漏路径。
      //
      //    `seenCalls` 累积本组全部调用：每条用例前后都有 resetRtkCalls()，日志会被清空，
      //    所以末尾的全量守护必须读累积数组而不是 rtkCalls()（否则只剩最后一条，守护名不副实）。
      const seenCalls = [];
      for (const cmd of ['git status --short', 'ls -la', 'git status && git diff', 'git log --oneline -5', 'cargo test --all']) {
        resetRtkCalls();
        const executed = await executedCommand(executor, { command: cmd });
        eq(G_E1, `正常命令「${cmd}」→ 被正常改写`, executed, `rtk ${cmd}`);
        const calls = rtkCalls();
        seenCalls.push(...calls);
        check(G_E1, `正常命令「${cmd}」→ 也带 -- 隔离符（上游 delegate 契约）`,
          calls.length === 1 && calls[0].isolated === true,
          `实际 argv: ${JSON.stringify(calls[0]?.argv)}`);
      }

      // 4) 首字符是空格但实际以 - 开头：trimStart 后应以 - 判断
      resetRtkCalls();
      const padded = '  -h';
      const executedPadded = await executedCommand(executor, { command: padded });
      seenCalls.push(...rtkCalls());
      check(G_E1, '前置空白的「  -h」→ 不得执行 help 文本',
        !/^Usage:/m.test(executedPadded), `实际执行: ${JSON.stringify(String(executedPadded).slice(0, 80))}`);

      // 5) 全量守护：本组所有用例跑完后，累积到的**每一条**调用都必须带 -- 隔离符。
      //    比逐条断言更严 —— 任何未来回退到「条件传 --」的改动，只要漏掉一条命令就变红，
      //    不必依赖某个具体用例恰好踩到 dash 形态。必须放在本组末尾（所有调用之后），
      //    且必须读 seenCalls（rtkCalls() 已被各用例的 reset 清空）。
      check(G_E1, `全量守护：本组累积 ${seenCalls.length} 次 rtk 调用无一例外都带 -- 隔离符`,
        seenCalls.length > 1 && seenCalls.every((c) => c.isolated === true),
        `未隔离的调用: ${JSON.stringify(seenCalls.filter((c) => c.isolated !== true).map((c) => c.argv))}`);
    }

    // E1b：真 rtk 分支（FAST 或无 rtk 时跳过）
    const G_E1B = 'E1b. 以 - 开头的命令（真 rtk）';
    if (FAST) {
      check(G_E1B, 'FAST 模式跳过真 rtk 确认（假 rtk 已完整覆盖 P1-1）', true);
    } else if (!real.available) {
      check(G_E1B, '真实 rtk 可用', false, '未找到 rtk，无法用真实 clap 行为确认 P1-1（假 rtk 已覆盖）');
    } else {
      const { executor } = await loadExecutor(real.bin);
      const dashCases = ['-h', '--help', '-hh', '-v', '--version', '--', '--skip-env', '-help', '--HELP', '-H'];
      for (const cmd of dashCases) {
        const executed = await executedCommand(executor, { command: cmd });
        check(G_E1B, `真 rtk「${cmd}」→ 最终执行内容不得是 help 文本`,
          !/^Rewrite a raw command/m.test(executed) && !/^Usage:/m.test(executed) && !/^Options:/m.test(executed),
          `实际执行: ${JSON.stringify(String(executed).slice(0, 120))}`);
        eq(G_E1B, `真 rtk「${cmd}」→ 最终执行的就是原命令`, executed, cmd);
      }
      // 记录 rtk 侧事实：不加 -- 时 -h 会吐出 help 并 exit 0，这正是 P1-1 的成因
      for (const cmd of ['-h', '--help', '-hh']) {
        const noIso = await new Promise((resolve) => {
          execFile(real.bin, ['rewrite', cmd], { timeout: 20000, windowsHide: true }, (err, stdout) => {
            resolve({ code: err ? (typeof err.code === 'number' ? err.code : String(err.code)) : 0, len: String(stdout || '').length });
          });
        });
        const withIso = await new Promise((resolve) => {
          execFile(real.bin, ['rewrite', '--', cmd], { timeout: 20000, windowsHide: true }, (err, stdout) => {
            resolve({ code: err ? (typeof err.code === 'number' ? err.code : String(err.code)) : 0, len: String(stdout || '').length });
          });
        });
        check(G_E1B, `成因取证：rewrite "${cmd}" 无 -- → exit ${noIso.code}/${noIso.len}字节，有 -- → exit ${withIso.code}/${withIso.len}字节`,
          noIso.code === 0 && noIso.len > 0 && withIso.code === 1 && withIso.len === 0,
          `未加 -- 时 exit=${noIso.code} 输出 ${noIso.len} 字节；加 -- 后 exit=${withIso.code} 输出 ${withIso.len} 字节`);
      }
      // 正向防回归：正常命令改写结果不变
      for (const cmd of ['git status --short', 'ls -la', 'git status && git diff', 'git log --oneline -5', 'cargo test --all']) {
        const direct = await realRewrite(real.bin, cmd);
        const executed = await executedCommand(executor, { command: cmd });
        eq(G_E1B, `真 rtk 正向：${cmd} → 改写结果与 rtk 契约一致`, executed, expectedCommandFor(cmd, direct.code, direct.out),
          `rtk exit=${direct.code} out=${JSON.stringify(direct.out)}`);
        check(G_E1B, `真 rtk 正向：${cmd} → 未被 help 文本污染`, !/^Usage:/m.test(executed), `实际: ${JSON.stringify(executed)}`);
      }
    }

    // ─────────── E. 纯函数单测（若 index.js 导出） ───────────
    const G_E = 'E. 纯函数单测';
    {
      const { mod } = await loadExecutor(FAKE_RTK_BIN);
      const candidates = ['isRtkInvocation', 'isAlreadyRtk', 'isRtkCommand', 'shouldSkipRewrite', 'skipRewrite', 'needsRecursionGuard', 'isRecursiveRtk'];
      const found = candidates.filter((n) => typeof mod[n] === 'function');
      if (!found.length) {
        check(G_E, '导出可测的递归防护纯函数', false,
          `未从 index.js 导出以下任一名字: ${candidates.join(', ')} —— 递归防护只能靠行为测试间接覆盖，建议导出纯函数`);
      } else {
        check(G_E, `找到纯函数导出: ${found.join(', ')}`, true);
        for (const name of found) {
          const fn = mod[name];
          // 应判为「已是 rtk 调用」——与上游 registry.rs:832/2004 的意图一致，且覆盖更多写法
          const yes = [
            'rtk', 'rtk git status', 'rtk.exe git status',
            'RTK git status', 'RTK.EXE git status', 'Rtk Git Status',
            'C:\\Users\\x\\.local\\bin\\rtk.exe git status',
            'C:/Users/x/.local/bin/rtk.exe git status',
            './rtk git status', '/usr/local/bin/rtk git status',
            '"rtk" git status', "'rtk' git status",
            '"C:\\Program Files\\rtk\\rtk.exe" git status',
            'RTK_DISABLED=1 rtk git status',
            'FOO=bar BAZ=1 rtk git status',
            'rtk git status && rtk git log',
            'rtk ls; rtk grep x',
            'rtk git status | rtk grep foo',
            'rtk git status\nrtk git log',
            // 引号内的分隔符不能被当作段边界：否则 `rtk grep "foo;bar"` 会被切成
            // `rtk grep "foo` + `bar"`，第二段首词不是 rtk → 整条被误判为「非纯 rtk 调用」
            // （行为上只是多 spawn 一次 rtk，安全，但说明引号跟踪失效）
            'rtk grep "foo;bar"',
            "rtk grep 'a;b'",
            'rtk rg "x|y"',
            'rtk grep "a&&b"',
            'rtk git log --format="%h;%s"',
            'rtk grep "a;b" && rtk ls',
            'rtk git status && rtk grep "x;y"',
            'RTK grep "a;b"',
            'rtk.exe grep "a;b"',
            'rtk',
            'rtk.exe',
          ];
          for (const c of yes) check(G_E, `${name}(${JSON.stringify(c)}) === true`, fn(c) === true, `实际 ${JSON.stringify(fn(c))}`);

          // 关键反例：含非 rtk 段的复合命令**不能**被判为「纯 rtk 调用」，否则首段丢失改写
          const no = [
            'git status', 'ls -la', 'echo rtk', 'echo hi', '',
            // 规范 §② 末条 / §③ 唯一分歧点：rtk 比较的是 **trim 后** 的行并回吐 trim 形态，
            // 所以带前后空白的 rtk 命令对 rtk 是一次真实改写（去空白），不是恒等调用。
            // 插件若判为 true 就会 skip 掉这次归一化 —— 这正是 §③ 表里唯一的分歧。
            '  rtk git status', 'rtk git status ', '\trtk git status', ' rtk', '  rtk  ',
            'ls -la && rtk git status',
            'rtk git status && ls -la',
            'ls; rtk git status',
            'ls | rtk grep foo',
            'echo "rtk git status"',
            // 引号内出现 ; | && 后的切词必须正确：引号内的分隔符不能切断段
            'echo "a;b" && rtk git status',
            "echo 'x|y' ; rtk git status",
            'git log --format="a;b" && rtk ls',
            'echo "a&&b" && rtk git status',
            // 引号内的分隔符若被误当成分隔点，会切出一个假的「rtk 段」：
            //   `echo "a;rtk git status"` 若在引号内 ; 处切断，后半段首词就是 rtk → 误判为纯 rtk 调用
            'echo "x;rtk git status"',
            "echo 'x|rtk ls'",
            'git log --format="%h;rtk git status"',
            'echo "a&&rtk git status"',
            'printf "rtk git status"',
            'echo "rtk git status" && echo "rtk git log"',
          ];
          for (const c of no) check(G_E, `${name}(${JSON.stringify(c)}) === false`, fn(c) === false, `实际 ${JSON.stringify(fn(c))}`);

          // 冗余分隔符 / 尾随操作符：仍应判为纯 rtk 调用（空段不得破坏判定）
          const emptySegmentCases = [
            'rtk git status;;', 'rtk git status &&', 'rtk git status ||',
            '&& rtk git status', 'rtk git status && && rtk ls',
            'rtk git status\n\nrtk ls', 'rtk;rtk', 'rtk&&rtk',
            'rtk  git  status',
          ];
          for (const c of emptySegmentCases) {
            check(G_E, `${name}(${JSON.stringify(c)}) === true（空段/多余操作符不影响）`,
              fn(c) === true, `实际 ${JSON.stringify(fn(c))}`);
          }

          // 空白边缘类必须按 Rust 的 `is_whitespace` 判，而不是 JS 的 `trim()`：
          // 两者恰好差 U+0085 NEL —— Rust 会 trim、JS 不会。实测 rtk 1.2.1：
          // `"rtk git status\u0085"` -> exit 3 + `"rtk git status"`（真实改写），
          // 所以这里必须返回 false 把归一化交给 rtk，否则就是一次漏改写。
          const edgeWhitespaceCases = [
            'rtk git status\u0085', '\u0085rtk git status',
            'rtk git status\t', 'rtk git status\n', 'rtk git status\u00a0',
            'rtk git status\u3000', 'rtk git status\u2028',
          ];
          for (const c of edgeWhitespaceCases) {
            check(G_E, `${name}(${JSON.stringify(c)}) === false（边缘空白交回 rtk 归一化）`,
              fn(c) === false, `实际 ${JSON.stringify(fn(c))} —— 漏掉去空白归一化`);
          }

          // 透明前缀（规范 §⑤ / §⑦.1）：包装命令必须保留自己的首词，绝不能被判成
          // 「已是 rtk 调用」，否则 rtk 就没有机会剥前缀再改写内部命令
          // （`uv run pytest` -> `uv run rtk pytest`）。
          // 这一组**不依赖真 rtk**，所以放在 E 组而不是 C2 组 —— 审查 P1-2 指出：
          // 透明前缀的不变量原先只在 C2（受 RTK_TEST_FAST 跳过）里有断言，
          // 而 CI 固定跑 FAST，等于发布门禁上没有裁判。
          const transparentPrefixCases = [
            'uv run git status', 'uv run pytest', 'uv run rtk git status',
            'timeout 30 git status', 'timeout 30 rtk git status',
            'time git status', 'time rtk git status',
            'nice git status', 'nice -n 5 rtk git status',
            'noglob git status', 'noglob rtk git status',
            'command git status', 'command rtk git status',
            'exec git status', 'exec rtk git status',
            'nocorrect git status', 'nocorrect rtk git status',
            'direnv exec . git status',
          ];
          for (const c of transparentPrefixCases) {
            check(G_E, `${name}(${JSON.stringify(c)}) === false（透明前缀不得被误判）`,
              fn(c) === false, `实际 ${JSON.stringify(fn(c))} —— 被误判为已是 rtk 调用`);
          }
        }
      }
    }

    // ─────────── F. 复合命令与管道（真 rtk 的 oracle） ───────────
    const G_F = 'F. 复合命令与管道（真 rtk）';
    if (FAST) {
      check(G_F, 'FAST 模式跳过真 rtk 组', true);
    } else if (!real.available) {
      check(G_F, '真实 rtk 可用', false, '未找到 rtk，跳过真 rtk 相关用例');
    } else {
      const { executor } = await loadExecutor(real.bin);
      const compounds = [
        'git status && git push',
        'ls; git status',
        'ls | grep foo',
        'ls > out.txt',
        'echo $(date)',
        'git status || git log',
        'echo hi && echo bye',
      ];
      for (const cmd of compounds) {
        const { code, out } = await realRewrite(real.bin, cmd);
        const expected = expectedCommandFor(cmd, code, out);
        const actual = await executedCommand(executor, { command: cmd });
        eq(G_F, `「${cmd}」→ 与 rtk(exit ${code}) 契约一致`, actual, expected,
          `rtk 输出 ${JSON.stringify(out)}`);
      }
      // `ls | grep foo` 的关键点：rtk 只改写管道后段（`ls | rtk grep foo`），插件整体透传结果即可
      {
        const { code, out } = await realRewrite(real.bin, 'ls | grep foo');
        check(G_F, '管道：rtk 只改写能识别的段，插件不改结构', code === 3 && out === 'ls | rtk grep foo',
          `rtk 实测 exit=${code} out=${JSON.stringify(out)}`);
      }
      // ── 规范 §④：复合 / 后台 / 管道 / 分组 / 续行 / 多行（真 rtk）──
      // 每条都用 rtk 真实产物当预言机，同时断言 rtk 侧退出码（规范 §④ 已定论），
      // 双向锁：rtk 行为漂移会红，插件偏离 rtk 契约也会红。
      const CONT = 'git status \\\ngit log';   // 行继续符：反斜杠 + 换行
      const MULTI = 'git status\ngit log';             // 真换行
      const compoundCases = [
        // [命令, rtk 期望退出码, 依据规范 §④ 的说明]
        ['git status & git log', 3, '后台 & → 两段各自改写'],
        ['sleep 1 & git status', 3, '后台 & → 只改能识别的段'],
        ['git status |& git log', 1, '|& 不支持 → 整条拒绝'],
        ['git status;;git log', 3, ';; → 逐段改写'],
        ['{ git status; }', 1, '花括号分组 → 拒绝'],
        ['(git status)', 1, '子 shell 分组 → 拒绝'],
        ['git status 2>&1', 3, '2>&1 非写重定向 → 可改写'],
        ['cat -v f.txt', 1, 'cat 非 -n 旗标 → 拒绝'],
        ['cat -n f.txt', 3, 'cat -n → rtk read -n'],
        ['if true; then git status; fi', 1, 'BLOCK_KEYWORDS 打头 → 拒绝'],
        [CONT, 3, '行继续符 → 折叠成单行'],
        [MULTI, 3, '多行 → 逐行改写'],
      ];
      for (const [cmd, wantCode, note] of compoundCases) {
        const { code, out } = await realRewrite(real.bin, cmd);
        const expected = expectedCommandFor(cmd, code, out);
        const actual = await executedCommand(executor, { command: cmd });
        eq(G_F, `[§④ ${note}] rtk 退出码`, code, wantCode);
        eq(G_F, `[§④ ${note}] ${JSON.stringify(cmd)} → 与 rtk 契约一致`, actual, expected,
          `rtk 输出 ${JSON.stringify(out)}`);
        // 拒绝改写的用例：插件必须原样执行，不得自作主张加前缀
        if (wantCode === 1) {
          eq(G_F, `[§④ ${note}] 拒绝改写时插件原样执行`, actual, cmd);
        }
      }
      // 形态锁：避免「契约一致」掩盖两边的形态差异
      {
        const cont = await realRewrite(real.bin, CONT);
        eq(G_F, '续行符 → rtk 折叠成单行（不得残留换行）', cont.out, 'rtk git status git log');
        eq(G_F, '续行符 → 插件采纳折叠后的单行',
          await executedCommand(executor, { command: CONT }), 'rtk git status git log');
        const multi = await realRewrite(real.bin, MULTI);
        eq(G_F, '多行 → rtk 输出保持两行', multi.out.split(String.fromCharCode(10)).length, 2);
        eq(G_F, '多行 → 两行各自带 rtk', multi.out,
          ['rtk git status', 'rtk git log'].join(String.fromCharCode(10)));
        eq(G_F, '多行 → 插件采纳逐行改写结果',
          await executedCommand(executor, { command: MULTI }),
          ['rtk git status', 'rtk git log'].join(String.fromCharCode(10)));
      }
    }

    // ─────────── G. 命令族冒烟（真 rtk，核心诉求「适配所有命令」） ───────────
    const G_G = 'G. 命令族冒烟（真 rtk）';
    const FAMILIES = [
      ['cloud', ['aws s3 ls', 'docker ps', 'kubectl get pods', 'curl -I https://example.com']],
      ['dotnet', ['dotnet build', 'dotnet restore']],
      ['git', ['git status', 'git log --oneline', 'gh pr list', 'glab mr list', "jj log -r 'all()'", "jj log -p -r 'all()'", 'jj log --git']],
      ['go', ['go test ./...', 'go build', 'golangci-lint run']],
      ['js', ['npm run build', 'vitest run', 'tsc --noEmit', 'eslint .', 'prettier --check .', 'next build', 'npx jest']],
      ['jvm', ['mvn test', 'gradlew build']],
      ['php', ['php artisan list', 'phpunit', 'phpstan analyse', 'composer install']],
      ['python', ['pytest -q', 'ruff check', 'mypy .', 'pip install x', 'uv sync']],
      ['ruby', ['rspec', 'rake test', 'rubocop', 'bundle install']],
      ['rust', ['cargo test', 'cargo build', 'cargo clippy']],
      ['scala', ['sbt test', 'sbt compile']],
      ['system', ['ls -la', 'cat f.txt', 'head -5 f.txt', 'rg foo', 'find . -name x', 'tree', 'du -sh .']],
    ];
    const passthrough = ['echo hi', 'pwd', 'env', 'mkdir -p a', 'rm x', 'which node', 'whoami', 'Get-ChildItem', 'npm test', 'tail f.txt'];
    if (FAST) {
      check(G_G, 'FAST 模式跳过命令族冒烟', true);
    } else if (!real.available) {
      check(G_G, '真实 rtk 可用', false, '未找到 rtk，跳过命令族冒烟');
    } else {
      const { executor } = await loadExecutor(real.bin);
      for (const [family, cmds] of FAMILIES) {
        let rewritten = 0;
        for (const cmd of cmds) {
          const { code, out } = await realRewrite(real.bin, cmd);
          const expected = expectedCommandFor(cmd, code, out);
          const actual = await executedCommand(executor, { command: cmd });
          eq(G_G, `[${family}] ${cmd} → 契约一致`, actual, expected, `rtk exit=${code} out=${JSON.stringify(out)}`);
          if (actual !== cmd) rewritten += 1;
        }
        check(G_G, `[${family}] 至少一条真实命令被改写`, rewritten > 0, `${cmds.length} 条里改写了 ${rewritten} 条`);
      }
      for (const cmd of passthrough) {
        const { code, out } = await realRewrite(real.bin, cmd);
        if (code === 1) {
          eq(G_G, `[无等价] ${cmd} → 原样透传`, await executedCommand(executor, { command: cmd }), cmd);
        } else {
          const expected = expectedCommandFor(cmd, code, out);
          eq(G_G, `[无等价探测] ${cmd} → 契约一致`, await executedCommand(executor, { command: cmd }), expected);
        }
      }
    }

    // ─────────── H. 模块契约（导出、候选路径、peer 范围） ───────────
    const G_H = 'H. 模块契约';
    {
      const { mod } = await loadExecutor(FAKE_RTK_BIN);
      eq(G_H, 'default 导出是类', typeof mod.default, 'function');
      eq(G_H, 'dshPackageJsonCandidates 是函数', typeof mod.dshPackageJsonCandidates, 'function');

      const cands = mod.dshPackageJsonCandidates('E:\\Tool\\DSH');
      check(G_H, '候选路径含 node_modules/@deepseek-ai/dsh/package.json',
        cands.some((p) => p.includes('node_modules') && p.includes('@deepseek-ai') && p.endsWith('package.json')),
        JSON.stringify(cands));
      check(G_H, '候选路径含 POSIX lib/node_modules 布局', cands.some((p) => p.includes('lib') && p.includes('node_modules')), JSON.stringify(cands));
      check(G_H, '候选路径含 Electron app.asar 布局',
        cands.some((p) => p.includes('resources') && p.includes('app.asar') && p.includes('dsh')), JSON.stringify(cands));
      check(G_H, '内核解析含 npm -g shim 布局链（argv[1] 推导，服务器无头安装必需）',
        readFileSync(path.join(ROOT, 'index.js'), 'utf8').includes('process.argv[1]'), '');

      const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
      check(G_H, 'package.json 声明 dsh.bundle.patch', pkg.dsh?.bundle?.patch === './cordis.patch.yml', JSON.stringify(pkg.dsh));
      check(G_H, 'files 白名单包含 index.js 与 cordis.patch.yml',
        pkg.files.includes('index.js') && pkg.files.includes('cordis.patch.yml'), JSON.stringify(pkg.files));
      const peerRange = pkg.peerDependencies?.['@deepseek-ai/dsh-pwsh-sandbox'];
      check(G_H, 'peerDependencies 声明 dsh-pwsh-sandbox', typeof peerRange === 'string' && peerRange.length > 0, String(peerRange));
      if (peerRange) {
        check(G_H, 'peer 范围覆盖 0.2.1-rc.3（includePrerelease）', satisfies(peerRange, '0.2.1-rc.3', { includePrerelease: true }), peerRange);
        check(G_H, 'peer 范围覆盖 0.2.2-rc.1（includePrerelease）', satisfies(peerRange, '0.2.2-rc.1', { includePrerelease: true }), peerRange);
        check(G_H, 'peer 范围覆盖 0.2.2-rc.5（includePrerelease）', satisfies(peerRange, '0.2.2-rc.5', { includePrerelease: true }), peerRange);
        check(G_H, 'peer 范围覆盖 0.3.0-rc.3（includePrerelease）', satisfies(peerRange, '0.3.0-rc.3', { includePrerelease: true }), peerRange);
        check(G_H, 'peer 范围默认语义会漏判预发布（说明 includePrerelease 必需）',
          !satisfies(peerRange, '0.2.1-rc.3'), peerRange);
      }
      // devDependencies 必须与 0.3.0-rc.3 同版：sandbox 包自身不成立时
      // （0.3.0-rc.3 把 peer 收紧到 @deepseek-ai/cordis ~4.2.1）本地 npm install 会 ERESOLVE，
      // 所以 cordis 也要显式声明。这两条锁住「本地参照与运行时内核同版线」。
      const devSandbox = pkg.devDependencies?.['@deepseek-ai/dsh-pwsh-sandbox'];
      check(G_H, 'devDependencies 的 pwsh-sandbox 对齐 0.3.0-rc.3',
        devSandbox === '0.3.0-rc.3', String(devSandbox));
      const devCordis = pkg.devDependencies?.['@deepseek-ai/cordis'];
      check(G_H, 'devDependencies 显式声明 cordis 4.2.1（0.3.0-rc.3 的 peer 要求）',
        devCordis === '4.2.1', String(devCordis));
      check(G_H, 'package.json 声明不再维护（deprecated 字段非空）',
        typeof pkg.deprecated === 'string' && pkg.deprecated.length > 0, String(pkg.deprecated));

      const patchText = readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8');
      check(G_H, 'cordis.patch.yml 禁用原 pwsh-sandbox 行',
        /- id: pwsh-sandbox\s*\n\s*disabled: true/.test(patchText), '');
      check(G_H, 'cordis.patch.yml 禁用原 bash-sandbox 行（多端）',
        /- id: bash-sandbox\s*\n\s*disabled: true/.test(patchText), '');
      check(G_H, 'cordis.patch.yml 插入 rtk-pwsh-shell 与 rtk-bash-shell 双行',
        patchText.includes('rtk-pwsh-shell') && patchText.includes('rtk-bash-shell'), '');
      check(G_H, '双 insert 行平台互斥 guard',
        patchText.includes("disabled: !!js process.platform !== 'win32'")
        && patchText.includes("disabled: !!js process.platform === 'win32'"), '');

      const bashPeer = pkg.peerDependencies?.['@deepseek-ai/dsh-bash-sandbox'];
      check(G_H, 'peerDependencies 声明 dsh-bash-sandbox（多端）',
        typeof bashPeer === 'string' && bashPeer.length > 0, String(bashPeer));
      if (bashPeer) {
        check(G_H, 'bash peer 覆盖 0.2.2-rc.3（includePrerelease）',
          satisfies(bashPeer, '0.2.2-rc.3', { includePrerelease: true }), bashPeer);
        check(G_H, 'bash peer 覆盖 0.2.2-rc.5（includePrerelease）',
          satisfies(bashPeer, '0.2.2-rc.5', { includePrerelease: true }), bashPeer);
        check(G_H, 'bash peer 覆盖 0.3.0-rc.3（includePrerelease）',
          satisfies(bashPeer, '0.3.0-rc.3', { includePrerelease: true }), bashPeer);
        check(G_H, 'bash peer 默认语义会漏判预发布（includePrerelease 必需）',
          !satisfies(bashPeer, '0.2.2-rc.3'), bashPeer);
      }

      // ─────────── I. 多端 bash 执行器（RTK_TEST_PLATFORM） ───────────
      // Windows 上跑 linux/darwin 分支：走真实模块加载路径（resolveCorePackage →
      // 假 dsh 安装里的 @deepseek-ai/dsh-bash-sandbox），验证基类选择、改写链路、
      // 递归防护、失败安全与 spec 字段透传在 bash 基类上完全一致。
      const G_I = 'I. 多端 bash 执行器';
      {
        const { mod } = await loadExecutor(FAKE_RTK_BIN);
        check(G_I, 'resolveCorePackage 已导出', typeof mod.resolveCorePackage === 'function');
        eq(G_I, 'win32 → pwsh-sandbox/SandboxPwshExecutor',
          JSON.stringify(mod.resolveCorePackage('win32')),
          JSON.stringify({ package: '@deepseek-ai/dsh-pwsh-sandbox', export: 'SandboxPwshExecutor' }));
        eq(G_I, 'linux → bash-sandbox/SandboxBashExecutor',
          JSON.stringify(mod.resolveCorePackage('linux')),
          JSON.stringify({ package: '@deepseek-ai/dsh-bash-sandbox', export: 'SandboxBashExecutor' }));
        eq(G_I, 'darwin → 同 linux 走 bash 基类',
          mod.resolveCorePackage('darwin').export, 'SandboxBashExecutor');

        // linux 平台：走真实模块加载路径，default 的基类是假 SandboxBashExecutor
        process.env.FAKE_SCENARIO = 'exit3';
        const linux = await loadExecutor(FAKE_RTK_BIN, 'linux');
        eq(G_I, 'linux 加载 → default 是类', typeof linux.mod.default, 'function');
        eq(G_I, 'linux 加载 → 基类是 SandboxBashExecutor',
          Object.getPrototypeOf(Object.getPrototypeOf(linux.executor)).constructor.name, 'SandboxBashExecutor');
        eq(G_I, 'linux 改写链路 → git status 改写成功',
          await executedCommand(linux.executor, { command: 'git status' }), 'rtk git status');

        // linux 递归防护
        resetRtkCalls();
        eq(G_I, 'linux 递归防护 → rtk 前缀原样',
          await executedCommand(linux.executor, { command: 'rtk git status' }), 'rtk git status');
        eq(G_I, 'linux 递归防护 → 不调用 rtk', rtkCallCount(), 0);

        // linux fail-open：exit 1 无等价 → 原样执行
        eq(G_I, 'linux exit 1 → 原样执行',
          await executedCommand(linux.executor, { command: 'systemctl status nginx' }, 'exit1'),
          'systemctl status nginx');

        // darwin 平台
        const darwin = await loadExecutor(FAKE_RTK_BIN, 'darwin');
        eq(G_I, 'darwin 加载 → 基类是 SandboxBashExecutor',
          Object.getPrototypeOf(Object.getPrototypeOf(darwin.executor)).constructor.name, 'SandboxBashExecutor');
        process.env.FAKE_SCENARIO = 'exit3';
        eq(G_I, 'darwin 改写链路 → ls -la 改写成功',
          await executedCommand(darwin.executor, { command: 'ls -la' }), 'rtk ls -la');

        // bash 端 spec 字段保留（sandboxPolicy 是 bash-sandbox resolve() 的产物）
        const spec = {
          command: 'git status', workdir: '/srv/project', timeoutMs: 999,
          env: { A: '1' }, signal: 'SIG', sandboxPolicy: { mode: 'workspace-write' },
        };
        const r = await runExecute(linux.executor, spec);
        const got = r.specs.at(-1) || {};
        eq(G_I, 'bash 端改写后 command', got.command, 'rtk git status');
        for (const field of ['workdir', 'timeoutMs', 'env', 'signal', 'sandboxPolicy']) {
          check(G_I, `bash 端字段 ${field} 原样透传`,
            JSON.stringify(got[field]) === JSON.stringify(spec[field]),
            `期望 ${JSON.stringify(spec[field])}，实际 ${JSON.stringify(got[field])}`);
        }

        // linux ENOENT：bash 服务器上最常见的场景（rtk 不在 PATH）
        const linuxMissing = await loadExecutor(MISSING_RTK_BIN, 'linux');
        process.env.FAKE_SCENARIO = 'exit3';
        const rm1 = await runExecute(linuxMissing.executor, { command: 'git status' });
        eq(G_I, 'linux ENOENT → 原样执行', rm1.specs.at(-1)?.command, 'git status');
        check(G_I, 'linux ENOENT → 告警一次', rm1.warn.length === 1, `实际 ${JSON.stringify(rm1.warn)}`);

        // 恢复默认平台：基类必须与宿主平台一致（win32→pwsh，其余→bash）——
        // 断言按宿主平台动态判定，套件在 Windows 与 Linux runner 上都成立
        const win = await loadExecutor(FAKE_RTK_BIN);
        eq(G_I, '默认平台加载 → 基类与宿主平台一致',
          Object.getPrototypeOf(Object.getPrototypeOf(win.executor)).constructor.name,
          process.platform === 'win32' ? 'SandboxPwshExecutor' : 'SandboxBashExecutor');
        eq(G_I, '默认平台改写链路 → 正常',
          await executedCommand(win.executor, { command: 'git status' }), 'rtk git status');
      }

      // ─────────── J. 统计模块（rtk history.db 读取 + 路由契约） ───────────
      // 不依赖真 rtk：用临时 sqlite 库造数据。node:sqlite 自 Node 22.5 起内置，
      // 更早的 runner 上「读不到」本身就是契约的一部分（fail-open 返回 ok:false），
      // 所以两种环境都断言。BS 用来构造 Windows 路径，避免源码里堆反斜杠转义。
      const G_J = 'J. 统计模块';
      {
        const BS = String.fromCharCode(92);
        const LONG_PATH = BS + BS + '?' + BS + 'D:' + BS + 'Code' + BS + 'DSH-Rtk-rewrite';
        const OTHER_PATH = BS + BS + '?' + BS + 'D:' + BS + 'Code' + BS + 'other';
        const stats = await import(pathToFileURL(path.join(ROOT, 'lib', 'stats.js')).href);

        check(G_J, 'normalizeProjectPath 已导出', typeof stats.normalizeProjectPath === 'function');
        eq(G_J, '空串归一化仍为空', stats.normalizeProjectPath(''), '');
        eq(G_J, 'Windows 长路径前缀被剥离并转小写',
          stats.normalizeProjectPath(LONG_PATH), 'd:/code/dsh-rtk-rewrite');
        eq(G_J, '反斜杠与尾部分隔符归一',
          stats.normalizeProjectPath('D:' + BS + 'Code' + BS + 'X' + BS), 'd:/code/x');
        eq(G_J, '已归一化的输入保持不变',
          stats.normalizeProjectPath('d:/code/x'), 'd:/code/x');
        eq(G_J, '长路径与普通路径归一后相等（本项目两种写法都能命中）',
          stats.normalizeProjectPath(LONG_PATH), stats.normalizeProjectPath('D:/Code/DSH-Rtk-rewrite'));

        const sqlite = await import('node:sqlite').catch(() => null);
        if (sqlite === null) {
          // Node < 22.5：没有 node:sqlite，读统计必须优雅降级而不是抛。
          const degraded = await stats.readRtkStats({ db: path.join(TMP, 'absent.db') });
          eq(G_J, 'node:sqlite 缺失时 readRtkStats fail-open', degraded.ok, false);
          check(G_J, 'node:sqlite 缺失时带 error 文案',
            typeof degraded.error === 'string' && degraded.error.length > 0, JSON.stringify(degraded));
        } else {
          const dbPath = path.join(TMP, 'history.db');
          rmSync(dbPath, { force: true });
          const db = new sqlite.DatabaseSync(dbPath);
          db.exec('CREATE TABLE commands (id INTEGER PRIMARY KEY, timestamp TEXT NOT NULL, '
            + 'original_cmd TEXT NOT NULL, rtk_cmd TEXT NOT NULL, input_tokens INTEGER NOT NULL, '
            + 'output_tokens INTEGER NOT NULL, saved_tokens INTEGER NOT NULL, savings_pct REAL NOT NULL, '
            + 'exec_time_ms INTEGER DEFAULT 0, project_path TEXT DEFAULT \'\')');
          const ins = db.prepare('INSERT INTO commands (timestamp, original_cmd, rtk_cmd, '
            + 'input_tokens, output_tokens, saved_tokens, savings_pct, project_path) VALUES (?,?,?,?,?,?,?,?)');
          ins.run('2026-11-30T01:00:00Z', 'a', 'rtk a', 100, 50, 50, 50, LONG_PATH);
          ins.run('2026-11-30T02:00:00Z', 'b', 'rtk b', 200, 150, 50, 25, OTHER_PATH);
          ins.run('2026-11-30T03:00:00Z', 'c', 'rtk c', 10, 10, 0, 0, LONG_PATH);
          db.close();

          const all = await stats.readRtkStats({ db: dbPath });
          eq(G_J, '全局汇总 ok', all.ok, true);
          eq(G_J, '全局命令数', all.total.commands, 3);
          eq(G_J, '全局节省 token', all.total.saved, 100);
          eq(G_J, '全局 pct = saved / (output + saved)', all.total.pct, 32.3);
          eq(G_J, '未给 cwd 时 project 为 null', all.project, null);

          const proj = await stats.readRtkStats({ db: dbPath, cwd: 'D:/Code/DSH-Rtk-rewrite' });
          eq(G_J, '本项目命令数（长路径与普通路径都命中）', proj.project.commands, 2);
          // 本项目两条记录：saved 50 + 0 = 50；output 50 + 10 = 60；
          // 分母是「原本会进上下文的量」= output + saved = 110 → 45.5%。
          eq(G_J, '本项目节省 token', proj.project.saved, 50);
          eq(G_J, '本项目 pct = saved / (output + saved)', proj.project.pct, 45.5);
          eq(G_J, '本项目 lastAt 取最新一条', proj.project.lastAt, '2026-11-30T03:00:00Z');

          const none = await stats.readRtkStats({ db: dbPath, cwd: 'D:/Code/none' });
          eq(G_J, '无记录的项目命令数为 0', none.project.commands, 0);
          eq(G_J, '无记录的项目 pct 为 0（不除零）', none.project.pct, 0);
          eq(G_J, '库不存在时 fail-open', (await stats.readRtkStats({ db: path.join(TMP, 'absent.db') })).ok, false);
        }

        // 路由契约：方法、端点、连接栅栏各自的行为。
        const http = await import(pathToFileURL(path.join(ROOT, 'lib', 'http.js')).href);
        check(G_J, 'handleStatsRequest 已导出', typeof http.handleStatsRequest === 'function');
        const callRoute = async (req, ctx) => {
          const out = { statusCode: 0, headers: {}, body: '' };
          const res = {
            get statusCode() { return out.statusCode; },
            set statusCode(v) { out.statusCode = v; },
            setHeader(k, v) { out.headers[k.toLowerCase()] = v; },
            end(b) { out.body = b === undefined ? '' : String(b); },
            get headersSent() { return out.body !== ''; },
          };
          await http.handleStatsRequest(req, res, ctx);
          let parsed = null;
          try { parsed = JSON.parse(out.body); } catch { parsed = null; }
          return { status: out.statusCode, body: parsed, headers: out.headers };
        };
        const noServices = { get: () => undefined };

        const health = await callRoute({ method: 'GET', url: '/rtk-stats/api/health', headers: {} }, noServices);
        eq(G_J, 'health 返回 200', health.status, 200);
        eq(G_J, 'health 返回 ok', health.body.ok, true);
        eq(G_J, '响应带 no-store', health.headers['cache-control'], 'no-store');

        const bogus = await callRoute({ method: 'GET', url: '/rtk-stats/api/bogus', headers: {} }, noServices);
        eq(G_J, '未知端点返回 404', bogus.status, 404);

        const post = await callRoute({ method: 'POST', url: '/rtk-stats/api/summary', headers: {} }, noServices);
        eq(G_J, '非 GET 返回 405', post.status, 405);
        eq(G_J, '405 带 Allow 头', post.headers.allow, 'GET, HEAD');

        const guarded = { get: (name) => name === 'connection' ? { requestRejection: () => 401 } : undefined };
        const denied = await callRoute({ method: 'GET', url: '/rtk-stats/api/summary', headers: {} }, guarded);
        eq(G_J, '连接栅栏 401 原样透出', denied.status, 401);
        eq(G_J, '401 返回 UNAUTHORIZED 码', denied.body.code, 'UNAUTHORIZED');

        const forbidden = { get: (name) => name === 'connection' ? { requestRejection: () => 403 } : undefined };
        const denied403 = await callRoute({ method: 'GET', url: '/rtk-stats/api/summary', headers: {} }, forbidden);
        eq(G_J, '连接栅栏 403 原样透出', denied403.status, 403);
        eq(G_J, '403 返回 FORBIDDEN 码', denied403.body.code, 'FORBIDDEN');

        // 会话 header.cwd 是项目权威：sessions 给得出就用它，给不出才退回 query。
        const withSession = {
          get: (name) => name === 'sessions'
            ? { get: (id) => id === 'sess-1' ? { header: { cwd: 'D:/Code/DSH-Rtk-rewrite' } } : undefined }
            : undefined,
        };
        const noDb = await callRoute(
          { method: 'GET', url: '/rtk-stats/api/summary?sessionId=sess-1&cwd=D:/Code/wrong', headers: {} },
          withSession,
        );
        eq(G_J, '会话可解析时 summary 走 200', noDb.status, 200);
        check(G_J, 'summary 返回 ok 字段', typeof noDb.body.ok === 'boolean', JSON.stringify(noDb.body));
        // 顶层 `unattributed` 是全局口径，必须由 HTTP 真的给出来：只在测试里被调用的
        // 导出等于丢进黑洞（P1-2）。它必须与 session 并列存在于同一个响应里。
        check(G_J, 'summary 顶层带全局 unattributed 数字',
          typeof noDb.body.unattributed === 'number', JSON.stringify(noDb.body.unattributed));
        check(G_J, 'summary 带 session 快照',
          noDb.body.session !== null && typeof noDb.body.session === 'object', JSON.stringify(noDb.body.session));
        eq(G_J, '单会话快照的 unattributed 恒为 0（D1 契约）', noDb.body.session.unattributed, 0);

        // 客户端与 patch 契约：dsh.client 声明、files 白名单、patch 里的统计行。
        const pkgJ = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
        eq(G_J, 'dsh.client.platform 为 web', pkgJ.dsh?.client?.platform, 'web');
        check(G_J, 'dsh.client.inject 含 locale',
          Array.isArray(pkgJ.dsh?.client?.inject) && pkgJ.dsh.client.inject.includes('@deepseek-ai/dsh-client-locale'),
          JSON.stringify(pkgJ.dsh?.client));
        check(G_J, 'dsh.client.inject 不声明未安装的包（只保留 locale）',
          Array.isArray(pkgJ.dsh?.client?.inject) && pkgJ.dsh.client.inject.length === 1,
          JSON.stringify(pkgJ.dsh?.client?.inject));
        eq(G_J, 'exports 暴露 ./client', pkgJ.exports?.['./client'], './client/client.js');
        check(G_J, 'files 白名单包含 lib 与 client',
          pkgJ.files.includes('lib') && pkgJ.files.includes('client'), JSON.stringify(pkgJ.files));
        const patchJ = readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8');
        check(G_J, 'patch 插入 rtk-stats 行', patchJ.includes('id: rtk-stats'), '');
        check(G_J, 'rtk-stats 指向 lib/stats-plugin.js',
          patchJ.includes('dsh-pwsh-rtk-rewrite/lib/stats-plugin.js'), '');
        const clientSrc = readFileSync(path.join(ROOT, 'client', 'client.js'), 'utf8');
        check(G_J, '客户端注册 conversation.composer.dock 席位',
          clientSrc.includes('conversation.composer.dock'), '');
        check(G_J, '客户端 API 前缀与 lib/http.js 一致',
          clientSrc.includes('/rtk-stats/api')
          && readFileSync(path.join(ROOT, 'lib', 'stats-plugin.js'), 'utf8').includes('/rtk-stats/api'), '');
      }

      // ─────────── K. 客户端读数模块（composer dock 席位） ───────────
      // 客户端文件是宿主 __ModuleLoader__ 形态的单文件模块：没有 window 就没有
      // 加载入口，所以这里临时造 window/document 两个最小替身，跑完即还原。
      // 断言只覆盖注册契约与软失败——组件渲染属于浏览器场景，不在这里假装。
      const G_K = 'K. 客户端读数模块';
      {
        const clientPath = path.join(ROOT, 'client', 'client.js');
        const clientSrc = readFileSync(clientPath, 'utf8');
        const savedWindow = globalThis.window;
        const savedDocument = globalThis.document;
        const styles = [];
        let loaded = null;
        try {
          globalThis.document = {
            head: { appendChild: (el) => styles.push(el) },
            getElementById: () => null,
            createElement: () => ({ id: '', textContent: '' }),
          };
          globalThis.window = { __ModuleLoader__: { load: (entry) => { loaded = entry; } } };
          new Function(clientSrc)();

          eq(G_K, '模块 id 是包名', loaded?.id, 'dsh-pwsh-rtk-rewrite');
          eq(G_K, '模块经 __ModuleLoader__.load 注册', typeof loaded?.factory, 'function');

          const reactStub = {
            createElement: (...args) => ({ args }),
            useState: (init) => [init, () => {}],
            useEffect: () => {},
          };
          const requireStub = (name) => {
            if (name === 'react') return reactStub;
            throw new Error('unexpected require: ' + name);
          };
          const clientExports = loaded.factory(requireStub);
          eq(G_K, 'exports.apply 是函数', typeof clientExports.apply, 'function');
          eq(G_K, 'exports.inject 只声明 slots 与 locale',
            JSON.stringify(clientExports.inject), JSON.stringify(['slots', 'locale']));

          const registrations = [];
          const fakeCtx = {
            locale: null,
            slots: {
              inject: (name, fn) => { registrations.push({ kind: 'inject', name }); return fn(); },
              register: (opts, comp) => {
                registrations.push({ kind: 'register', name: opts.name, id: opts.id, order: opts.order, comp: typeof comp });
                return () => {};
              },
            },
            effect: (fn, label) => { registrations.push({ kind: 'effect', label }); return fn(); },
          };
          clientExports.apply(fakeCtx);

          const dock = registrations.find((r) => r.kind === 'register');
          eq(G_K, '注册到 conversation.composer.dock 席位', dock?.name, 'conversation.composer.dock');
          eq(G_K, '席位条目 id 为 rtk-stats', dock?.id, 'rtk-stats');
          eq(G_K, 'order 排宿主自带统计（0）之后', dock?.order, 5);
          eq(G_K, '注册的是函数组件', dock?.comp, 'function');
          check(G_K, '注册包在 slots.inject 内（等席位就绪）',
            registrations.some((r) => r.kind === 'inject' && r.name === 'conversation.composer.dock'),
            JSON.stringify(registrations.map((r) => r.kind + ':' + (r.name || r.label))));
          check(G_K, '注册包在 ctx.effect 内（插件卸载可注销）',
            registrations.some((r) => r.kind === 'effect'), JSON.stringify(registrations.map((r) => r.kind)));
          eq(G_K, '样式只注入一次', styles.length, 1);

          // 缺 slots 的宿主（老内核）必须软失败：抛出去会连累整条 apply 链。
          let threw = null;
          try { clientExports.apply({ effect: () => {}, locale: null }); } catch (error) { threw = error; }
          eq(G_K, '宿主缺 slots 时不抛（软失败）', threw, null);
        } finally {
          globalThis.window = savedWindow;
          globalThis.document = savedDocument;
        }
      }

      // ─────────── L. 会话统计（按会话记账 + 子代理上溯 + HTTP 契约） ───────────
      // 台账是模块级单例（lib/session-stats.js 的 Map），所以每个子块开头都
      // resetSessionStats()，并用互不相同的 sessionId 隔离；不依赖块间顺序。
      // 不碰真 rtk：改写分支用假 rtk（FAKE_RTK_BIN + 假 dsh 执行器），旁路分支
      // 直接喂假 exec 给 tools/pre-execute 监听器。因此 FAST 与全量模式都跑。
      const G_L = 'L. 会话统计';
      {
        const ledger = await import(pathToFileURL(path.join(ROOT, 'lib', 'session-stats.js')).href);
        const noSessions = { get: () => undefined };
        const snapOf = (sessionId, ctx) => ledger.sessionSnapshot(ctx ?? noSessions, sessionId);

        // ---- L1 导出契约与两类计数 ----
        eq(G_L, '导出 recordRewrite', typeof ledger.recordRewrite, 'function');
        eq(G_L, '导出 recordBypass', typeof ledger.recordBypass, 'function');
        eq(G_L, '导出 resolveRootSessionId', typeof ledger.resolveRootSessionId, 'function');
        eq(G_L, '导出 sessionSnapshot', typeof ledger.sessionSnapshot, 'function');
        eq(G_L, '取不到会话键时的兜底桶名是 unknown', ledger.UNKNOWN_SESSION, 'unknown');

        ledger.resetSessionStats();
        eq(G_L, 'resetSessionStats 清空全部桶', ledger.sessionBucketCount(), 0);
        eq(G_L, 'recordRewrite 返回 true',
          ledger.recordRewrite('L-basic', { from: 'git status', to: 'rtk git status', workdir: 'D:/Code/x' }), true);
        eq(G_L, 'recordBypass 返回 true',
          ledger.recordBypass('L-basic', { command: 'ls -la', workdir: 'D:/Code/x', tool: 'ops_bash' }), true);

        const basic = snapOf('L-basic');
        eq(G_L, '两类计数分别累计（rewritten/bypassed）', basic.rewritten + '/' + basic.bypassed, '1/1');
        eq(G_L, 'commands = rewritten + bypassed', basic.commands, 2);
        eq(G_L, 'entries 条数等于记账次数', basic.entries.length, 2);
        eq(G_L, 'entries 保留 kind', basic.entries.map((e) => e.kind).join(','), 'rewritten,bypassed');
        eq(G_L, 'rewritten 条目 from/to 原样保存',
          basic.entries[0].from + '|' + basic.entries[0].to, 'git status|rtk git status');
        eq(G_L, 'rewritten 条目 tool 固定为 ctx.shell', basic.entries[0].tool, 'ctx.shell');
        eq(G_L, 'bypassed 条目 to 为空（从未被改写）', basic.entries[1].to, '');
        eq(G_L, 'bypassed 条目记录工具名', basic.entries[1].tool, 'ops_bash');
        eq(G_L, '条目带原始 sessionId', basic.entries[0].sessionId, 'L-basic');
        eq(G_L, '本会话自身条目 subagent 为 false', basic.entries.every((e) => e.subagent === false), true);
        eq(G_L, '条目带 at 时间戳', typeof basic.entries[0].at, 'number');
        eq(G_L, '会话条目不含 saved 字段（会话口径只给次数）',
          Object.prototype.hasOwnProperty.call(basic.entries[0], 'saved'), false);
        eq(G_L, '其它会话看不到本会话的条目', snapOf('L-other').commands, 0);

        // ---- L2 会话键兜底（空串 / undefined / null 全落 unknown） ----
        ledger.resetSessionStats();
        ledger.recordRewrite('', { from: 'a', to: 'rtk a' });
        ledger.recordBypass(undefined, { command: 'b', tool: 'ops_bash' });
        ledger.recordRewrite(null, { from: 'c', to: 'rtk c' });
        const unknownSnap = snapOf('unknown');
        eq(G_L, '空串会话键落 unknown 桶', unknownSnap.rewritten, 2);
        eq(G_L, 'undefined 会话键落 unknown 桶', unknownSnap.bypassed, 1);
        eq(G_L, 'unknown 桶 commands 汇总', unknownSnap.commands, 3);
        eq(G_L, 'unknown 桶条目也标 subagent:false', unknownSnap.entries.every((e) => e.subagent === false), true);
        eq(G_L, '具体会话不会把 unknown 桶算进自己', snapOf('L-nobody').commands, 0);
        // D1 已修（lead 修于 lib/session-stats.js）：单会话快照不得包含任何无法证明
        // 属于它的条目。unknown 桶连会话 id 都没有，既不算给任何人，也不冒充「本会话
        // 有未归因条目」。这两条断言锁修复后的契约，回退会立刻变红。
        eq(G_L, 'unknown 桶不串进任意会话的 unattributed（D1 修复）', snapOf('L-nobody').unattributed, 0);
        eq(G_L, 'unknown 桶自己查询时能看到自己的条目', unknownSnap.unattributed, 0);

        // 正向对照：别的会话只要能解析成别的根，就一条都不串进来。
        const twoRoots = {
          get: (n) => n === 'sessions'
            ? { get: (id) => ({ header: { id, origin: 'main', delegationDepth: 0 } }) }
            : undefined,
        };
        ledger.recordBypass('L-root-other', { command: 'z', tool: 'ops_bash' });
        eq(G_L, '已解析成别的根的会话不串进本会话', snapOf('L-nobody', twoRoots).unattributed, 0);
        eq(G_L, '已解析成别的根的会话也不计入 commands', snapOf('L-nobody', twoRoots).commands, 0);

        // ---- L3 父子上溯与 unattributed ----
        ledger.resetSessionStats();
        const ROOT_SID = 'session-root-L';
        const CHILD_SID = 'uuid-child-L';
        const GRAND_SID = 'uuid-grand-L';
        const headerMap = {
          [ROOT_SID]: { id: ROOT_SID, origin: 'main', delegationDepth: 0 },
          [CHILD_SID]: { id: CHILD_SID, origin: 'subagent', parentSession: ROOT_SID, delegationDepth: 1 },
          [GRAND_SID]: { id: GRAND_SID, origin: 'subagent', parentSession: CHILD_SID, delegationDepth: 2 },
        };
        const sessionsCtx = {
          get: (name) => name === 'sessions'
            ? { get: (id) => headerMap[id] ? { header: headerMap[id] } : undefined }
            : undefined,
        };
        eq(G_L, '子会话一跳上溯到根会话', ledger.resolveRootSessionId(sessionsCtx, CHILD_SID).id, ROOT_SID);
        eq(G_L, '孙会话两跳上溯到根会话', ledger.resolveRootSessionId(sessionsCtx, GRAND_SID).id, ROOT_SID);
        eq(G_L, '上溯成功时 resolved 为 true', ledger.resolveRootSessionId(sessionsCtx, GRAND_SID).resolved, true);
        eq(G_L, '根会话自身 resolved 为 true', ledger.resolveRootSessionId(sessionsCtx, ROOT_SID).resolved, true);
        eq(G_L, '空会话 id 直接判不可解析',
          JSON.stringify(ledger.resolveRootSessionId(sessionsCtx, '')), JSON.stringify({ id: '', resolved: false }));
        eq(G_L, '会话不存在时不猜父会话',
          JSON.stringify(ledger.resolveRootSessionId(sessionsCtx, 'ghost-L')),
          JSON.stringify({ id: 'ghost-L', resolved: false }));
        eq(G_L, '无 sessions 服务时 resolved 为 false',
          ledger.resolveRootSessionId(noSessions, CHILD_SID).resolved, false);
        eq(G_L, 'sessions 服务抛异常时不向上抛',
          ledger.resolveRootSessionId({ get: () => { throw new Error('no sessions'); } }, CHILD_SID).resolved, false);

        ledger.recordRewrite(ROOT_SID, { from: 'a', to: 'rtk a' });
        ledger.recordRewrite(CHILD_SID, { from: 'b', to: 'rtk b' });
        ledger.recordBypass(GRAND_SID, { command: 'c', tool: 'ops_bash' });
        ledger.recordBypass('ghost-L', { command: 'd', tool: 'ops_bash' });

        const rootSnap = ledger.sessionSnapshot(sessionsCtx, ROOT_SID);
        eq(G_L, '子/孙会话记录并入根会话（commands）', rootSnap.commands, 3);
        eq(G_L, '并入后 rewritten/bypassed 分别正确', rootSnap.rewritten + '/' + rootSnap.bypassed, '2/1');
        eq(G_L, 'subagents 统计并入的子会话个数', rootSnap.subagents, 2);
        eq(G_L, '子会话条目带 subagent:true', rootSnap.entries.filter((e) => e.subagent).length, 2);
        eq(G_L, '根会话自身条目 subagent:false', rootSnap.entries.filter((e) => !e.subagent).length, 1);
        eq(G_L, '子会话条目保留原始子会话 id（不就地改写）',
          rootSnap.entries.filter((e) => e.subagent).every((e) => e.sessionId !== ROOT_SID), true);
        eq(G_L, '裸 uuid 子会话能并入带前缀的根会话（不做前缀假设）', rootSnap.subagents, 2);
        // 上溯失败的具名桶同样不串进本会话（D1 的另一半）：它是个具体会话，只是不知道
        // 挂在哪，无法证明与本会话相关就不能计入本会话的任何字段。
        eq(G_L, '上溯失败的桶不串进本会话的 unattributed（D1 修复）', rootSnap.unattributed, 0);
        eq(G_L, '上溯失败的桶仍可在全局口径里被数到', ledger.globalUnattributed(sessionsCtx), 1);
        eq(G_L, 'unattributed 不计入 commands', rootSnap.commands, 3);

        // ---- L4 深度防环 ----
        ledger.resetSessionStats();
        let cycCalls = 0;
        const cycCtx = {
          get: (name) => name === 'sessions' ? {
            get: (id) => {
              cycCalls += 1;
              if (id !== 'CYC-A' && id !== 'CYC-B') return undefined;
              return { header: { id, origin: 'subagent', parentSession: id === 'CYC-A' ? 'CYC-B' : 'CYC-A', delegationDepth: 1 } };
            },
          } : undefined,
        };
        const cycStart = Date.now();
        const cycResult = ledger.resolveRootSessionId(cycCtx, 'CYC-A');
        const cycMs = Date.now() - cycStart;
        eq(G_L, 'A→B→A 环在上溯深度上限内终止', cycResult.resolved, false);
        check(G_L, '环上溯最多查询 10 次（MAX_ROOT_DEPTH）', cycCalls <= 10, 'getCalls=' + cycCalls);
        check(G_L, '环上溯不挂死（耗时 < 1000ms）', cycMs < 1000, cycMs + 'ms');
        let selfCalls = 0;
        const selfResult = ledger.resolveRootSessionId({
          get: (n) => n === 'sessions'
            ? {
              get: (id) => {
                selfCalls += 1;
                return id === 'SELF' ? { header: { id: 'SELF', origin: 'subagent', parentSession: 'SELF', delegationDepth: 1 } } : undefined;
              },
            }
            : undefined,
        }, 'SELF');
        eq(G_L, '自环（parentSession 等于自己）立即终止',
          JSON.stringify(selfResult), JSON.stringify({ id: 'SELF', resolved: false }));
        eq(G_L, '自环只查询 1 次（靠 parent === current 短路，不靠深度上限兜底）', selfCalls, 1);

        // origin 判定：只有 origin === 'subagent' 的会话才上溯。delegationDepth 非 0
        // 但 origin 不是 subagent（fork / 分支会话）必须当根，否则会把别人的会话吞进来。
        const forkCtx = {
          get: (n) => n === 'sessions'
            ? {
              get: (id) => id === 'FORK'
                ? { header: { id: 'FORK', origin: 'main', parentSession: 'OTHER-ROOT', delegationDepth: 3 } }
                : { header: { id: 'OTHER-ROOT', origin: 'main', delegationDepth: 0 } },
            }
            : undefined,
        };
        eq(G_L, 'origin 不是 subagent 的会话不上溯（fork 当根）',
          JSON.stringify(ledger.resolveRootSessionId(forkCtx, 'FORK')),
          JSON.stringify({ id: 'FORK', resolved: true }));
        eq(G_L, 'delegationDepth 0 视为根（即便 origin 是 subagent）',
          JSON.stringify(ledger.resolveRootSessionId({
            get: (n) => n === 'sessions'
              ? { get: (id) => id === 'D0' ? { header: { id: 'D0', origin: 'subagent', parentSession: 'P', delegationDepth: 0 } } : undefined }
              : undefined,
          }, 'D0')),
          JSON.stringify({ id: 'D0', resolved: true }));

        // ---- L5 明细环形上限（每会话 500 条） ----
        ledger.resetSessionStats();
        const CAP_SID = 'L-cap';
        for (let i = 0; i < 501; i += 1) ledger.recordBypass(CAP_SID, { command: 'c' + i, tool: 'ops_bash' });
        const capSnap = snapOf(CAP_SID);
        eq(G_L, '明细上限 500 条（超出淘汰最旧）', capSnap.entries.length, 500);
        eq(G_L, '计数是累计值，不受明细窗口裁剪', capSnap.bypassed, 501);
        eq(G_L, '淘汰的是最旧一条（首条变成 c1）', capSnap.entries[0].from, 'c1');
        eq(G_L, '保留的是最新一条（末条是 c500）', capSnap.entries[capSnap.entries.length - 1].from, 'c500');
        eq(G_L, '明细按时间升序排列',
          capSnap.entries.every((e, i) => i === 0 || capSnap.entries[i - 1].at <= e.at), true);

        // ---- L6 会话桶上限（进程内最多 64 个会话） ----
        ledger.resetSessionStats();
        for (let i = 0; i < 70; i += 1) ledger.recordRewrite('L-multi-' + i, { from: 'x', to: 'rtk x' });
        eq(G_L, '会话桶上限 64', ledger.sessionBucketCount(), 64);
        eq(G_L, '最早创建的桶被淘汰', snapOf('L-multi-0').rewritten, 0);
        eq(G_L, '最新的桶仍在', snapOf('L-multi-69').rewritten, 1);

        // ---- L7 记账失败必须自吞（不影响执行链路） ----
        ledger.resetSessionStats();
        eq(G_L, 'recordRewrite 遇到会抛异常的 facts 返回 false 而不抛',
          ledger.recordRewrite('L-boom', { from: { toString() { throw new Error('facts boom'); } }, to: 'rtk x' }), false);
        eq(G_L, '记账失败时不留下桶（对象字面量先求值）', ledger.sessionBucketCount(), 0);
        eq(G_L, 'recordBypass 遇到会抛异常的 command 返回 false',
          ledger.recordBypass('L-boom', { command: { toString() { throw new Error('cmd boom'); } } }), false);

        // ---- L8 改写链路：只有真改写才记账（假 rtk + 假 dsh 执行器） ----
        const { executor: L_EX } = await loadExecutor(FAKE_RTK_BIN);
        const EXEC_SID = 'session-L-exec';
        const specOf = (command, env) => (env === undefined
          ? { command, workdir: 'D:/Code/DSH-Rtk-rewrite' }
          : { command, workdir: 'D:/Code/DSH-Rtk-rewrite', dshEnv: env });

        ledger.resetSessionStats();
        eq(G_L, '改写成功（exit 3）→ 命令被改写',
          await executedCommand(L_EX, specOf('git status', { DSH_SESSION_ID: EXEC_SID }), 'exit3'), 'rtk git status');
        const execSnap = snapOf(EXEC_SID);
        eq(G_L, '改写成功记 1 条 rewritten', execSnap.rewritten, 1);
        // 条目缺失时取值不抛：让断言变红并报出实际内容，而不是让整套测试崩在这里
        // （崩了会连累后面所有组的断言，回归报告看不出真正原因）。
        const execEntry = execSnap.entries[0] ?? {};
        eq(G_L, '改写条目的 from/to 是真实命令对',
          execEntry.from + '|' + execEntry.to, 'git status|rtk git status');
        eq(G_L, '改写条目 tool 是 ctx.shell', execEntry.tool, 'ctx.shell');

        ledger.resetSessionStats();
        eq(G_L, 'exit 1（无等价）→ 原样执行',
          await executedCommand(L_EX, specOf('git status', { DSH_SESSION_ID: EXEC_SID }), 'exit1'), 'git status');
        eq(G_L, 'exit 1 不记账', snapOf(EXEC_SID).commands, 0);

        ledger.resetSessionStats();
        eq(G_L, '恒等回吐（rewritten 等于 command）→ 命令文本不变',
          await executedCommand(L_EX, specOf('git status', { DSH_SESSION_ID: EXEC_SID }), 'identity'), 'git status');
        eq(G_L, '恒等回吐不记账', snapOf(EXEC_SID).commands, 0);

        ledger.resetSessionStats();
        await executedCommand(L_EX, specOf('rtk git status', { DSH_SESSION_ID: EXEC_SID }), 'exit3');
        eq(G_L, 'rtk 自身调用早退且不记账（递归防护）', snapOf(EXEC_SID).commands, 0);

        ledger.resetSessionStats();
        await executedCommand(L_EX, specOf('git status'), 'exit3');
        eq(G_L, 'dshEnv 缺失 → 落 unknown 桶', snapOf('unknown').rewritten, 1);

        ledger.resetSessionStats();
        await executedCommand(L_EX, specOf('git status', {}), 'exit3');
        eq(G_L, 'dshEnv 里没有 DSH_SESSION_ID → 落 unknown 桶', snapOf('unknown').rewritten, 1);

        ledger.resetSessionStats();
        await executedCommand(L_EX, specOf('git status', { DSH_SESSION_ID: 42 }), 'exit3');
        eq(G_L, '会话键不是字符串 → 落 unknown 桶', snapOf('unknown').rewritten, 1);

        // 记账路径抛异常时，命令必须照常执行（记账是纯旁路）。
        ledger.resetSessionStats();
        const boomEnv = {};
        Object.defineProperty(boomEnv, 'DSH_SESSION_ID', {
          enumerable: true,
          get() { throw new Error('ledger boom'); },
        });
        const boomRun = await runExecute(L_EX, specOf('git status', boomEnv));
        eq(G_L, '记账抛异常时命令仍被改写执行',
          boomRun.specs.length ? boomRun.specs[boomRun.specs.length - 1].command : '(从未执行)', 'rtk git status');
        eq(G_L, '记账抛异常不向上抛', boomRun.thrown, null);
        check(G_L, '记账抛异常被 warn 吞掉并留痕',
          boomRun.warn.some((w) => w.indexOf('session stats skipped') !== -1), JSON.stringify(boomRun.warn));
        eq(G_L, '记账抛异常时不产生条目', snapOf('unknown').commands, 0);

        // ---- L9 绕过 ctx.shell 的旁路记账（tools/pre-execute） ----
        const plugin = await import(pathToFileURL(path.join(ROOT, 'lib', 'stats-plugin.js')).href);
        eq(G_L, 'BYPASS_SHELL_TOOLS 只含 ops_bash',
          JSON.stringify([...plugin.BYPASS_SHELL_TOOLS]), JSON.stringify(['ops_bash']));
        eq(G_L, 'ROUTE_PREFIX 与 client 一致', plugin.ROUTE_PREFIX, '/rtk-stats/api');

        const hooks = [];
        plugin.apply({
          effect: (fn) => { fn(); return () => {}; },
          on: (name, fn) => { hooks.push({ name, fn }); return () => {}; },
          inject: () => {},
        });
        eq(G_L, '注册了一个 tools/pre-execute 监听', hooks.length, 1);
        eq(G_L, '监听挂在 tools/pre-execute', hooks[0] && hooks[0].name, 'tools/pre-execute');

        const fire = async (exec) => {
          let nexted = 0;
          const decision = await hooks[0].fn(exec, () => { nexted += 1; return Promise.resolve({ kind: 'allow' }); });
          return { decision, nexted };
        };
        const agentOf = (sessionId) => ({ session: { header: { id: sessionId } } });
        const BYPASS_SID = 'session-L-bypass';

        ledger.resetSessionStats();
        const fired = await fire({ name: 'ops_bash', arguments: { command: 'git status', workdir: 'D:/x' }, agent: agentOf(BYPASS_SID) });
        eq(G_L, 'ops_bash 记账后仍放行（不改任何决策）', fired.decision && fired.decision.kind, 'allow');
        eq(G_L, '监听永远调用 next()', fired.nexted, 1);
        const bypassSnap = snapOf(BYPASS_SID);
        eq(G_L, 'ops_bash 记 bypassed', bypassSnap.bypassed, 1);
        eq(G_L, '旁路条目 from 是命令文本', bypassSnap.entries[0].from, 'git status');
        eq(G_L, '旁路条目 tool 是 ops_bash', bypassSnap.entries[0].tool, 'ops_bash');
        eq(G_L, '旁路条目不进 rewritten', bypassSnap.rewritten, 0);

        // 白名单反向判：走 ctx.shell 的官方工具名绝不能进 bypassed（否则与 rewritten 双重计数）
        await fire({ name: 'pwsh', arguments: { command: 'git status' }, agent: agentOf(BYPASS_SID) });
        await fire({ name: 'pwsh_persistent', arguments: { command: 'git status' }, agent: agentOf(BYPASS_SID) });
        await fire({ name: 'Bash', arguments: { command: 'git status' }, agent: agentOf(BYPASS_SID) });
        eq(G_L, '官方 pwsh / pwsh_persistent / Bash 都不进 bypassed', snapOf(BYPASS_SID).bypassed, 1);

        await fire({ name: 'ops_bash', arguments: { script_path: 'C:/tmp/a.sh' }, agent: agentOf(BYPASS_SID) });
        const scriptSnap = snapOf(BYPASS_SID);
        eq(G_L, 'script_path 形态记作 [script] <path>',
          scriptSnap.entries[scriptSnap.entries.length - 1].from, '[script] C:/tmp/a.sh');
        eq(G_L, 'script_path 形态也计数', scriptSnap.bypassed, 2);

        // 嵌套 dispatch：run_code 内部调 ops_bash 时 exec.parent 存在，同样要记账。
        ledger.resetSessionStats();
        const NESTED_SID = 'session-L-nested';
        const nestedFired = await fire({
          name: 'ops_bash',
          arguments: { command: 'ls -la' },
          agent: agentOf(NESTED_SID),
          parent: { id: 'exec-run-code-1', name: 'run_code' },
        });
        eq(G_L, '嵌套 dispatch（exec.parent 存在）也记账', snapOf(NESTED_SID).bypassed, 1);
        eq(G_L, '嵌套 dispatch 仍放行', nestedFired.decision && nestedFired.decision.kind, 'allow');

        ledger.resetSessionStats();
        await fire({ name: 'ops_bash', arguments: { command: 'x' } });
        eq(G_L, 'exec.agent 缺失 → 落 unknown 桶', snapOf('unknown').bypassed, 1);

        ledger.resetSessionStats();
        const undefinedFired = await fire(undefined);
        eq(G_L, 'exec 为 undefined 时不抛且照常 next', undefinedFired.nexted, 1);
        eq(G_L, 'exec 为 undefined 时不记账', ledger.sessionBucketCount(), 0);

        ledger.resetSessionStats();
        const nullArgsFired = await fire({ name: 'ops_bash', arguments: null, agent: agentOf('L-nullargs') });
        eq(G_L, 'arguments 为 null 时不抛', nullArgsFired.nexted, 1);
        eq(G_L, 'arguments 为 null 时仍记一条', snapOf('L-nullargs').bypassed, 1);
        eq(G_L, '命令文本为空串（不猜）', snapOf('L-nullargs').entries[0].from, '');

        // ---- L10 HTTP 契约：新增 session 字段，旧字段一个不少 ----
        const httpL = await import(pathToFileURL(path.join(ROOT, 'lib', 'http.js')).href);
        const callStatsRoute = async (req, ctx) => {
          const out = { statusCode: 0, headers: {}, body: '' };
          const res = {
            get statusCode() { return out.statusCode; },
            set statusCode(v) { out.statusCode = v; },
            setHeader(k, v) { out.headers[k.toLowerCase()] = v; },
            end(b) { out.body = b === undefined ? '' : String(b); },
            get headersSent() { return out.body !== ''; },
          };
          await httpL.handleStatsRequest(req, res, ctx);
          let parsed = null;
          try { parsed = JSON.parse(out.body); } catch { parsed = null; }
          return { status: out.statusCode, body: parsed, headers: out.headers };
        };

        ledger.resetSessionStats();
        const HTTP_SID = 'session-L-http';
        ledger.recordRewrite(HTTP_SID, { from: 'git status', to: 'rtk git status', workdir: 'D:/Code/DSH-Rtk-rewrite' });
        ledger.recordBypass(HTTP_SID, { command: 'ls', tool: 'ops_bash' });

        const summaryRes = await callStatsRoute(
          { method: 'GET', url: '/rtk-stats/api/summary?sessionId=' + HTTP_SID, headers: {} }, noSessions);
        eq(G_L, 'summary 仍返回 200', summaryRes.status, 200);
        eq(G_L, 'summary 保留 ok 字段', typeof summaryRes.body.ok, 'boolean');
        eq(G_L, 'summary 保留 db 字段', Object.prototype.hasOwnProperty.call(summaryRes.body, 'db'), true);
        check(G_L, 'ok:true 时 total 与 project 字段都在',
          summaryRes.body.ok !== true
            || (Object.prototype.hasOwnProperty.call(summaryRes.body, 'total')
              && Object.prototype.hasOwnProperty.call(summaryRes.body, 'project')),
          JSON.stringify(Object.keys(summaryRes.body)));
        eq(G_L, 'summary 新增 session 字段', typeof summaryRes.body.session, 'object');
        // session 缺失时取值不抛（同上：断言转红而非整套崩）。
        const sessionBody = summaryRes.body.session ?? {};
        const firstEntry = (sessionBody.entries ?? [])[0] ?? {};
        eq(G_L, 'session.commands = rewritten + bypassed', sessionBody.commands, 2);
        eq(G_L, 'session 明细带 sessionId', firstEntry.sessionId, HTTP_SID);
        eq(G_L, 'session 明细带 subagent 标记', firstEntry.subagent, false);
        eq(G_L, 'session 不带 token 口径（无 saved 字段）',
          Object.prototype.hasOwnProperty.call(sessionBody, 'saved'), false);

        const noSidRes = await callStatsRoute({ method: 'GET', url: '/rtk-stats/api/summary', headers: {} }, noSessions);
        const noSidSession = noSidRes.body.session ?? {};
        eq(G_L, 'sessionId 缺失时 session.id 为空串', noSidSession.id, '');
        eq(G_L, 'sessionId 缺失时 commands 为 0', noSidSession.commands, 0);
        eq(G_L, 'sessionId 缺失时 entries 为空数组', (noSidSession.entries ?? []).length, 0);


        const healthRes = await callStatsRoute({ method: 'GET', url: '/rtk-stats/api/health', headers: {} }, noSessions);
        eq(G_L, 'health 仍只回 ok（未掺 session）',
          Object.prototype.hasOwnProperty.call(healthRes.body, 'session'), false);
      }

      // ─────────── M. ops_bash 改写桥（spawn 包装：判据 / 同步契约 / 兜底 / 幂等还原 / 协调） ───────────
      // lib/spawn-rewrite.js 在模块加载时固化 RTK_BIN，因此用带 cache-busting
      // query 的动态 import 拿两份实例：SR_FAKE（假 rtk，FAKE_SCENARIO 控制退出码）
      // 与 SR_MISSING（RTK_BIN 指向不存在的路径）。两份实例与其它组共享同一个
      // lib/session-stats.js 单例（模块 URL 相同），每个子块用 resetSessionStats()
      // + 互不相同的 sessionId 隔离。全程不碰真 rtk，FAST 与全量模式都跑。
      const G_M = 'M. ops_bash 改写桥';
      {
        const ledgerM = await import(pathToFileURL(path.join(ROOT, 'lib', 'session-stats.js')).href);
        const loadSR = async (rtkBin) => {
          process.env.RTK_BIN = rtkBin;
          const url = pathToFileURL(path.join(ROOT, 'lib', 'spawn-rewrite.js')).href + '?sr=' + (++loadSeq);
          return await import(url);
        };
        const SR_FAKE = await loadSR(FAKE_RTK_BIN);
        const SR_MISSING = await loadSR(MISSING_RTK_BIN);
        delete process.env.RTK_BIN;
        const noSessionsM = { get: () => undefined };
        const snapOfM = (sessionId) => ledgerM.sessionSnapshot(noSessionsM, sessionId);
        const silent = { log: () => {}, warn: () => {} };
        const makeService = () => {
          const calls = [];
          return {
            calls,
            spawn(spec) { calls.push(spec); return { done: Promise.resolve({ exitCode: 0, signal: null }), collected: {} }; },
          };
        };
        const run = (svc, spec) => {
          const before = svc.calls.length;
          let thrown = null;
          let handle;
          try { handle = svc.spawn(spec); } catch (error) { thrown = error; }
          return { thrown, handle, last: svc.calls.length > before ? svc.calls[svc.calls.length - 1] : null };
        };
        // dsh-ops command 模式的 spec 形状（T1 probe3/probe5 取证）。
        const userSpec = (command, sessionId, overrides) => ({
          argv: ['C:/Program Files/Git/bin/bash.exe', '-c', command],
          cwd: 'D:/Code/DSH-Rtk-rewrite',
          stdio: { stdin: { data: '' }, stdout: { spill: { maxBytes: 1 } }, stderr: {} },
          graceMs: 3000,
          env: sessionId === undefined ? { DSH_SHELL: '1' } : { DSH_SHELL: '1', DSH_SESSION_ID: sessionId },
          ...(overrides ?? {}),
        });

        // ---- M1 判据三段式：用户命令 vs 五个基础设施 spawn ----
        ledgerM.resetSessionStats();
        process.env.FAKE_SCENARIO = 'exit3';
        const svcJ = makeService();
        const undoJ = SR_FAKE.patchSubprocessSpawn(svcJ, silent);
        const user = run(svcJ, userSpec('git status', 'M-user'));
        eq(G_M, '用户命令命中判据 → 尾部命令被改写', user.last ? user.last.argv.at(-1) : '(未透传)', 'rtk git status');
        eq(G_M, '改写后 cwd/graceMs/argv 头部原样透传',
          user.last.cwd + '|' + user.last.graceMs + '|' + user.last.argv[0],
          'D:/Code/DSH-Rtk-rewrite|3000|C:/Program Files/Git/bin/bash.exe');
        eq(G_M, '改写记进 spec.env 指定的会话', snapOfM('M-user').rewritten, 1);
        check(G_M, 'spawn 同步返回 handle（非 thenable）',
          !!user.handle && typeof user.handle.then !== 'function');
        check(G_M, 'handle.done 是 Promise（SubprocessHandle 形状未被破坏）',
          !!user.handle && user.handle.done instanceof Promise);
        const infraSpecs = {
          'wsl-worker': { argv: ['C:/wsl.exe', '-d', 'Ubuntu', '-e', '/init', 'worker'], stdio: { stdin: 'ignore', stdout: 'pipe' }, env: { WSLENV: 'x' } },
          'result-storage': { argv: ['node', '--max-old-space-size=512', 'storage.js', '--compact'], stdio: { stdin: 'ignore', stdout: 'pipe' }, env: {} },
          'runtime-host': { argv: ['node', 'runtime-host.js', '--socket', '//./pipe/x'], stdio: { stdin: 'ignore', stdout: 'pipe' }, env: {} },
          'files(exchange)': { argv: ['tar', '-cf', '-', '-C', 'D:/x', 'src'], stdio: { stdin: { data: '' }, stdout: 'pipe' }, env: {} },
          'jobs(exchange)': { argv: ['bash', '-c', 'bg-worker'], stdio: { stdin: { data: '' }, stdout: { spill: { maxBytes: 1 } } }, env: {} },
        };
        for (const [name, infra] of Object.entries(infraSpecs)) {
          const r = run(svcJ, infra);
          eq(G_M, '基础设施 ' + name + ' 不命中判据 → argv 原样',
            r.last === null ? '(未透传)' : r.last.argv.join(' '), infra.argv.join(' '));
        }
        const scriptSpec = userSpec('ignored', 'M-script', { argv: ['bash', 'C:/tmp/a.sh'] });
        eq(G_M, 'script_path 模式（argv 无 -c 尾）→ 不改写',
          run(svcJ, scriptSpec).last.argv.join(' '), 'bash C:/tmp/a.sh');
        const shell0 = userSpec('git status', 'M-shell0', { env: { DSH_SHELL: '0', DSH_SESSION_ID: 'M-shell0' } });
        eq(G_M, 'DSH_SHELL 非 1（其余全齐）→ 不改写',
          run(svcJ, shell0).last.argv.at(-1), 'git status');
        undoJ();

        // ---- M2 confinement 前置 argv：判据必须看尾部 ----
        const confineSpec = userSpec('git status', 'M-confine', {
          argv: ['bwrap', '--ro-bind', '/usr', '--', '/msys/bash.exe', '-c', 'git status'],
        });
        const svcConfine = makeService();
        const undoConfine = SR_FAKE.patchSubprocessSpawn(svcConfine, silent);
        const confined = run(svcConfine, confineSpec);
        eq(G_M, 'confinement 前置 argv → 尾部命令仍被改写',
          confined.last ? confined.last.argv.at(-1) : '(未透传)', 'rtk git status');
        eq(G_M, 'confinement 前置 argv → runner 头部与 -c 保留',
          confined.last.argv[0] + '|' + confined.last.argv.at(-2), 'bwrap|-c');
        undoConfine();

        // ---- M3 原实现的同步 throw 原样透传 ----
        const svcThrow = { calls: [], spawn() { throw new Error('ENOENT-ish sync failure'); } };
        const undoThrow = SR_FAKE.patchSubprocessSpawn(svcThrow, silent);
        const propagated = run(svcThrow, userSpec('npm test', 'M-throw'));
        eq(G_M, '原实现同步 throw 原样透传（不吞、不改写错误分类）',
          propagated.thrown ? propagated.thrown.message : '(未抛出)', 'ENOENT-ish sync failure');
        undoThrow();

        // ---- M4 递归防护：rtk 前缀快路径，且不发起 rtk 调用 ----
        ledgerM.resetSessionStats();
        const logLinesBefore = readFileSync(LOG_FILE, 'utf8').split('\n').length;
        eq(G_M, 'rtk 前缀命令不改写（递归防护）',
          run(svcJ, userSpec('rtk git status', 'M-rtk')).last.argv.at(-1), 'rtk git status');
        eq(G_M, '递归防护快路径未发起任何 rtk rewrite 调用',
          readFileSync(LOG_FILE, 'utf8').split('\n').length, logLinesBefore);
        eq(G_M, '递归防护不产生记账', snapOfM('M-rtk').commands, 0);

        // ---- M5 改写失败兜底：rtk 缺失与全部异常形态原样 spawn 且不记账 ----
        const svcMissing = makeService();
        const undoMissing = SR_MISSING.patchSubprocessSpawn(svcMissing, silent);
        ledgerM.resetSessionStats();
        const missing = run(svcMissing, userSpec('git status', 'M-missing'));
        eq(G_M, 'rtk 不存在（ENOENT）→ 原样 spawn',
          missing.last ? missing.last.argv.at(-1) : '(未透传)', 'git status');
        eq(G_M, 'rtk 不存在 → 不产生记账', snapOfM('M-missing').commands, 0);
        undoMissing();
        const svcFallback = makeService();
        const undoFallback = SR_FAKE.patchSubprocessSpawn(svcFallback, silent);
        const fallbackCases = [
          ['exit1 无等价', 'exit1'],
          ['恒等回吐（stdout === 原命令）', 'identity'],
          ['exit 0 但 stdout 为空', 'exit0empty'],
          ['异常退出码 70', 'crash70'],
        ];
        for (const [name, scenario] of fallbackCases) {
          ledgerM.resetSessionStats();
          process.env.FAKE_SCENARIO = scenario;
          const sid = 'M-fb-' + scenario;
          const r = run(svcFallback, userSpec('git status', sid));
          eq(G_M, name + ' → 原样 spawn', r.last ? r.last.argv.at(-1) : '(未透传)', 'git status');
          eq(G_M, name + ' → 不产生记账', snapOfM(sid).commands, 0);
        }
        // 超时分支：fake rtk 挂起 → rewriteSync 5s 超时 → 原样（本组唯一一次真实等待）。
        ledgerM.resetSessionStats();
        process.env.FAKE_SCENARIO = 'timeout';
        const timeoutRun = run(svcFallback, userSpec('git status', 'M-fb-timeout'));
        eq(G_M, 'rtk 超时 → 原样 spawn', timeoutRun.last.argv.at(-1), 'git status');
        eq(G_M, 'rtk 超时 → 不产生记账', snapOfM('M-fb-timeout').commands, 0);
        undoFallback();

        // ---- M6 会话归因：缺失 / 非字符串 → unknown 桶，改写照做 ----
        ledgerM.resetSessionStats();
        process.env.FAKE_SCENARIO = 'exit3';
        const svcSess = makeService();
        const undoSess = SR_FAKE.patchSubprocessSpawn(svcSess, silent);
        eq(G_M, 'DSH_SESSION_ID 缺失 → 改写照做',
          run(svcSess, userSpec('git status')).last.argv.at(-1), 'rtk git status');
        eq(G_M, '缺失会话键 → unknown 桶 rewritten=1', snapOfM('unknown').rewritten, 1);
        eq(G_M, '缺失会话键 → 不串进具名会话', snapOfM('M-sessionless').commands, 0);
        eq(G_M, 'DSH_SESSION_ID 非字符串 → 改写照做',
          run(svcSess, userSpec('git log', 42)).last.argv.at(-1), 'rtk git log');
        eq(G_M, '非字符串会话键 → unknown 桶 rewritten=2', snapOfM('unknown').rewritten, 2);
        undoSess();

        // ---- M7 幂等：重复 patch 只包一层，二次 disposer 是 no-op ----
        const svcIdem = makeService();
        ledgerM.resetSessionStats();
        const undoIdem = SR_FAKE.patchSubprocessSpawn(svcIdem, silent);
        check(G_M, 'patch 后 SPAWN_PATCHED 标记可读', svcIdem[SR_FAKE.SPAWN_PATCHED] === true);
        const undoIdem2 = SR_FAKE.patchSubprocessSpawn(svcIdem, silent);
        check(G_M, '重复 patch 返回的仍是 disposer 形状', typeof undoIdem2 === 'function');
        undoIdem2();
        check(G_M, '二次 disposer 调用后包装仍在（no-op，标记未清）',
          svcIdem[SR_FAKE.SPAWN_PATCHED] === true);
        eq(G_M, '二次 disposer 调用后命令仍被改写',
          run(svcIdem, userSpec('git status', 'M-idem')).last.argv.at(-1), 'rtk git status');
        eq(G_M, '幂等保证只记一次 rewritten', snapOfM('M-idem').rewritten, 1);

        // ---- M8 卸载还原：首个 disposer 后 argv 不再改写，标记清零，可重新 patch ----
        undoIdem();
        eq(G_M, '卸载后 argv 不再改写',
          run(svcIdem, userSpec('git diff', 'M-restore')).last.argv.at(-1), 'git diff');
        check(G_M, '卸载后 SPAWN_PATCHED 标记清零', svcIdem[SR_FAKE.SPAWN_PATCHED] === false);
        const undoRe = SR_FAKE.patchSubprocessSpawn(svcIdem, silent);
        eq(G_M, '还原后可重新 patch 且再次生效',
          run(svcIdem, userSpec('git log', 'M-repatch')).last.argv.at(-1), 'rtk git log');
        undoRe();

        // ---- M9 兜底协调：SPAWN_PATCHED 生效时 pre-execute 跳过 bypassed ----
        const pluginM = await import(pathToFileURL(path.join(ROOT, 'lib', 'stats-plugin.js')).href);
        const hooksM = [];
        let patchedService = null;
        pluginM.apply({
          effect: (fn) => { fn(); return () => {}; },
          on: (name, fn) => { hooksM.push({ name, fn }); return () => {}; },
          get: (name) => (name === 'subprocess' ? patchedService : undefined),
          inject: () => {},
        });
        const fireM = async (exec) => {
          let nexted = 0;
          await hooksM[0].fn(exec, () => { nexted += 1; return Promise.resolve({ kind: 'allow' }); });
          return nexted;
        };
        const coordService = makeService();
        const undoCoord = SR_FAKE.patchSubprocessSpawn(coordService, silent);
        patchedService = coordService;
        ledgerM.resetSessionStats();
        // 全链：包装层改写并记 rewritten；同一条命令的 pre-execute 不再记 bypassed。
        eq(G_M, '全链：包装层把 ops_bash 命令改写',
          run(coordService, userSpec('git status', 'M-coord')).last.argv.at(-1), 'rtk git status');
        eq(G_M, '包装生效时监听仍放行（调用 next）',
          await fireM({ name: 'ops_bash', arguments: { command: 'git status', workdir: 'D:/x' }, agent: { session: { header: { id: 'M-coord' } } } }), 1);
        const coordSnap = snapOfM('M-coord');
        eq(G_M, '同一条命令只计一次：rewritten=1 且 bypassed=0',
          coordSnap.rewritten + '/' + coordSnap.bypassed, '1/0');
        // 包装缺席（标记缺位）：兜底接管，记 bypassed。
        patchedService = makeService();
        await fireM({ name: 'ops_bash', arguments: { command: 'ls -la' }, agent: { session: { header: { id: 'M-coord' } } } });
        eq(G_M, '包装缺席时兜底接管：bypassed=1 且 rewritten 仍为 1',
          snapOfM('M-coord').rewritten + '/' + snapOfM('M-coord').bypassed, '1/1');
        undoCoord();
        delete process.env.FAKE_SCENARIO;
      }
    }
  } finally {
    process.chdir(cwdBefore);
    teardownSandbox();
  }

  report(env);
}

// ────────────────────────────── 手写 semver（零依赖，够用即可） ──────────────────────────────

function parseSemver(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(v).trim());
  if (!m) throw new Error(`invalid version: ${v}`);
  return { core: [+m[1], +m[2], +m[3]], pre: m[4] ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p)) : [] };
}
function compareSemver(a, b) {
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i] < b.core[i] ? -1 : 1;
  if (!a.pre.length || !b.pre.length) return a.pre.length ? -1 : b.pre.length ? 1 : 0;
  for (let i = 0; ; i++) {
    const x = a.pre[i], y = b.pre[i];
    if (x === undefined || y === undefined) return x === y ? 0 : x === undefined ? -1 : 1;
    if (x === y) continue;
    if (typeof x !== typeof y) return typeof x === 'number' ? -1 : 1;
    return x < y ? -1 : 1;
  }
}
function satisfies(range, version, { includePrerelease = false } = {}) {
  const target = parseSemver(version);
  return range.split('||').some((set) => {
    const comparators = set.trim().split(/\s+/).filter(Boolean).map((token) => {
      const m = /^(>=|<=|>|<)?(.+)$/.exec(token);
      return { op: m[1] || '=', v: parseSemver(m[2]) };
    });
    const matched = comparators.every(({ op, v }) => {
      const c = compareSemver(target, v);
      return op === '>=' ? c >= 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : op === '<' ? c < 0 : c === 0;
    });
    if (!matched) return false;
    if (includePrerelease || !target.pre.length) return true;
    return comparators.some(({ v }) => v.pre.length && v.core.join('.') === target.core.join('.'));
  });
}

// ────────────────────────────── 报告 ──────────────────────────────

function report(env) {
  const groups = new Map();
  for (const r of results) {
    if (!groups.has(r.group)) groups.set(r.group, []);
    groups.get(r.group).push(r);
  }
  console.log('');
  console.log('══ rtk-rewrite 验证报告 ══════════════════════════════════════════');
  console.log(`目标模块: ${env.target}   模式:${env.mode}`);
  console.log(`环境: node ${env.node} / ${env.platform}-${env.arch} / rtk ${env.rtk.available ? env.rtk.version : '(未安装)'}`);
  console.log('');
  for (const [group, rows] of groups) {
    const pass = rows.filter((r) => r.ok).length;
    console.log(`── ${group}  [${pass}/${rows.length}]`);
    for (const r of rows) {
      if (r.ok) { console.log(`   ok   ${r.name}`); continue; }
      const tag = r.soft ? 'WARN' : 'FAIL';
      console.log(`   ${tag} ${r.name}${r.detail ? `\n          ↳ ${r.detail}` : ''}`);
    }
    console.log('');
  }

  const hardFail = results.filter((r) => !r.ok && !r.soft);
  const softWarn = results.filter((r) => !r.ok && r.soft);
  const passed = results.filter((r) => r.ok).length;

  console.log('══════════════════════════════════════════════════════════════════');
  console.log(`总计 ${results.length} 项：通过 ${passed} / 失败 ${hardFail.length} / 与契约不一致 ${softWarn.length}`);
  if (softWarn.length) {
    console.log('');
    console.log('与上游契约不一致（非阻断，默认应 FAIL，SOFT=1 时降级）：');
    for (const r of softWarn) console.log(`  · [${r.group}] ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
  }
  if (hardFail.length) {
    console.log('');
    console.log('失败项：');
    for (const r of hardFail) console.log(`  · [${r.group}] ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
    console.log('');
    console.log('RESULT: FAIL');
    process.exitCode = 1;
    return;
  }
  console.log('');
  console.log('RESULT: ALL PASS');
}

await main();
