/**
 * DSH native rtk bridge — a `ctx.shell` provider that transparently rewrites
 * every shell command through `rtk rewrite -- "<cmd>"` before execution, on
 * every platform DSH runs on.
 *
 * This module owns the executor only. The savings readout below the composer is
 * a separate capability in two other entries: `lib/stats-plugin.js` mounts
 * `/rtk-stats/api` on ctx.webServer (it reads rtk's own history.db), and
 * `client/client.js` registers the `conversation.composer.dock` seat. Neither
 * touches this class, so a missing route or seat never affects rewriting.
 *
 * Session accounting: execute() also reports every rewrite it performs to
 * `lib/session-stats.js` (in-memory, per session, no disk). rtk's own history.db
 * has no session column, so "how many commands were rewritten in this
 * conversation" can only be answered from inside the rewrite itself. The record
 * is taken inside its own try/catch and never feeds back into the execution path:
 * a failure there loses one accounting entry and nothing else. `lib/stats-plugin.js`
 * records the complementary half — shell commands that bypass ctx.shell
 * (`ops_bash`) and are therefore never rewritten — as a separate count, so the
 * two numbers are never mixed.
 *
 * Platform mapping (mirrors the kernel's own shell selection,
 * dsh-settings/lib/index.js: `shell: process.platform === "win32" ?
 * "pwsh-sandbox" : "bash-sandbox"`, and the base bundle dsh-base/cordis.patch.yml
 * which registers both lines with mutually exclusive platform guards):
 *   - win32:          extends SandboxPwshExecutor (@deepseek-ai/dsh-pwsh-sandbox)
 *   - linux / darwin: extends SandboxBashExecutor (@deepseek-ai/dsh-bash-sandbox)
 *
 * Design (per the deepseek-harness official plugin model):
 *  - Both base classes expose the same seam (docs/subsystems/shell.md: "Subclass,
 *    implement the abstract methods, and load the subclass as a plugin"):
 *    resolve() stamps the per-call sandbox policy, execute() wraps the platform
 *    shell argv via ctx.sandbox.
 *  - We subclass and intercept only execute(): rewrite spec.command first, then
 *    hand the rewritten spec to super.execute(), so confinement wraps the
 *    rewritten command and all sandbox facts/accounting stay intact.
 *  - `spec.command` is the raw command on both platforms: the UTF-8 output
 *    preamble is prepended at the spawnSpec layer inside PwshLocalExecutor
 *    (lib/index.js), and LocalBashExecutor has no preamble at all — its
 *    execute(spec) is just `executeArgv(spec, ["bash", "-c", spec.command])` —
 *    so the command text seen here is safe to feed to `rtk rewrite` directly.
 *  - Failure safety: any rewrite failure (rtk missing, exit 1 = no equivalent,
 *    exit 2 = deny, timeout) runs the original command unrewritten. Execution
 *    is never blocked or denied by this plugin. That tolerance covers the
 *    rewrite only — a failure thrown by super.execute() is the execution's
 *    own and propagates untouched (see execute()).
 *  - `rtk rewrite` already decomposes compound commands and pipelines itself
 *    (`&&`, `||`, `;`, `|`) and returns the whole line rewritten, so this
 *    plugin hands the entire command over as one string — it never splits.
 *  - There is no command allowlist here: rtk routes every command family
 *    (cloud/dotnet/git/go/js/jvm/php/python/ruby/rust/scala/system/...) from
 *    its own rule registry, so new rtk families are covered for free.
 *  - `isRtkInvocation` is a best-effort fast path that skips rewriting when
 *    every segment already calls rtk; it does not read through transparent
 *    wrappers (`uv run rtk ...`) or quoted env values (`FOO="a b" rtk ...`), and
 *    those misses are safe (its own comment carries the measured evidence).
 */
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { recordRewrite } from './lib/session-stats.js';

/**
 * Per-platform base executor, mirroring the kernel's own shell selection.
 * `RTK_TEST_PLATFORM` lets the verification suite load the non-Windows class
 * on a Windows runner; the module reads it once at import time, so leave it
 * unset in production.
 */
export function resolveCorePackage(platform = process.env.RTK_TEST_PLATFORM || process.platform) {
  return platform === 'win32'
    ? { package: '@deepseek-ai/dsh-pwsh-sandbox', export: 'SandboxPwshExecutor' }
    : { package: '@deepseek-ai/dsh-bash-sandbox', export: 'SandboxBashExecutor' };
}

/**
 * Resolve the dsh-shipped core executor package from the running dsh
 * installation. The npm registry copies of these packages often lag (or
 * diverge from) the copies shipped inside the running host, so the bundle
 * declares them as peerDependencies (for the market's host-aware discovery)
 * but loads the copies shipped inside the dsh install itself. Both
 * @deepseek-ai/dsh-pwsh-sandbox (Windows) and @deepseek-ai/dsh-bash-sandbox
 * (other platforms) are shared packages of the same kernel install, so one
 * resolution chain serves both platforms.
 *
 * Resolution order:
 *  1. `DSH_INSTALL_PACKAGE_JSON` env var — explicit override, path to the
 *     dsh installation's package.json
 *  2. Normal node resolution from this module (works when npm links the
 *     peer to a matching-version host)
 *  3. `<node install>/node_modules/@deepseek-ai/dsh` (Windows layout:
 *     E:\Tool\nvm\v24\node.exe → E:\Tool\nvm\v24\node_modules\...)
 *  4. `<node install>/../lib/node_modules/@deepseek-ai/dsh` (POSIX nvm
 *     layout: ~/.nvm/versions/node/v24/bin/node → .../lib/node_modules/...)
 *  5. `<exe dir>/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh`
 *     (Electron desktop layout: DeepSeek Harness.exe → the kernel packaged
 *     inside app.asar; readable because the desktop main process patches fs
 *     for asar, and this module runs inside that process)
 */
export function dshPackageJsonCandidates(nodeDir) {
  return [
    path.join(nodeDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
    path.join(nodeDir, '..', 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
    // Electron desktop app layout (DeepSeek Harness.exe ships the kernel in
    // resources/app.asar; see dsh-desktop-host's own cli.js bootstrap path).
    path.join(nodeDir, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
  ];
}

function resolveDshPackageJson() {
  if (process.env.DSH_INSTALL_PACKAGE_JSON) return process.env.DSH_INSTALL_PACKAGE_JSON;
  try {
    return createRequire(import.meta.url).resolve(`${CORE.package}/package.json`);
  } catch { /* not on the normal resolution chain */ }
  try {
    return createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json');
  } catch { /* dsh itself not installed as a dependency */ }
  const nodeDir = path.dirname(process.execPath);
  const candidates = [...dshPackageJsonCandidates(nodeDir)];
  // npm -g shim layouts: the dsh CLI starts as `node <prefix>/bin/dsh`, so
  // process.argv[1] names the shim while node itself may live under nvm or
  // /usr/bin — none of the execPath-based chains above can reach the kernel,
  // which npm installs into the prefix's own node_modules (POSIX global:
  // <prefix>/lib/node_modules, Windows global: <prefix>/node_modules). This is
  // the layout headless-server installs actually use; without it the module
  // throws at import time and the patch silently falls back to the native
  // shell (observed on a Ubuntu server, dsh 0.2.2-rc.1, 2026-11-15).
  const entryArg = process.argv[1];
  if (entryArg) {
    const entryDir = path.dirname(path.resolve(entryArg));
    candidates.push(
      path.join(entryDir, '..', 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
      path.join(entryDir, '..', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
      path.join(entryDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'),
    );
  }
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate)) return candidate;
    } catch { /* unreadable path */ }
  }
  throw new Error(
    `Cannot resolve the dsh core package "${CORE.package}". `,
    + `Set DSH_INSTALL_PACKAGE_JSON to the package.json of your dsh installation `,
    + `(e.g. <node dir>/node_modules/@deepseek-ai/dsh/package.json).`,
  );
}

const CORE = resolveCorePackage();
const ExecutorBase = createRequire(resolveDshPackageJson())(CORE.package)[CORE.export];
if (typeof ExecutorBase !== 'function') {
  throw new Error(
    `The dsh core package "${CORE.package}" (resolved via DSH_INSTALL_PACKAGE_JSON or the `,
    + `running dsh install) does not export "${CORE.export}". `,
    + `The plugin subclass cannot be built on this platform (${process.env.RTK_TEST_PLATFORM || process.platform}).`,
  );
}

const REWRITE_TIMEOUT_MS = 5000;
/**
 * Session key carried on the spec by dsh-shell-env
 * (`dsh-shell-env/src/index.ts`: `values[DSH_SESSION_ID_KEY] = execution.agent.session.header.id`).
 * Subagents get their own (child) session id here; the read side walks
 * `parentSession` back to the root conversation.
 */
const SESSION_ID_KEY = 'DSH_SESSION_ID';
const RTK_BIN = process.env.RTK_BIN || 'rtk';
const log = (...parts) => console.log('[rtk-rewrite]', ...parts);
const warn = (...parts) => console.warn('[rtk-rewrite]', ...parts);

let missingWarned = false;

const RTK_EXE_NAMES = new Set(['rtk', 'rtk.exe']);
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** Split a command line on unquoted `;` `&` `|` and newlines. */
function splitSegments(command) {
  const segments = [];
  let start = 0;
  let quote = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ';' || ch === '&' || ch === '|' || ch === '\n') {
      segments.push(command.slice(start, i));
      while (i + 1 < command.length && '&|'.includes(command[i + 1])) i++;
      start = i + 1;
    }
  }
  segments.push(command.slice(start));
  return segments.filter((segment) => segment.trim().length > 0);
}

/** Read the first word of a segment, honouring a wrapping quote pair. */
function firstWord(segment) {
  const text = segment.trimStart();
  const quote = text[0] === '"' || text[0] === "'" ? text[0] : null;
  if (quote) {
    const close = text.indexOf(quote, 1);
    return close === -1 ? text : text.slice(1, close);
  }
  const end = text.search(/[\s;|&]/);
  return end === -1 ? text : text.slice(0, end);
}

/** Does this segment's first real word name the rtk binary? */
function isRtkSegment(segment) {
  let rest = segment.trimStart();
  // Skip `FOO=1` env-assignment prefixes (`RTK_DISABLED=1 rtk ...`).
  for (;;) {
    const word = firstWord(rest);
    if (!ENV_ASSIGNMENT.test(word)) break;
    rest = rest.trimStart().slice(word.length);
  }
  let word = firstWord(rest).replace(/^["']|["']$/g, '');
  const basename = word.split(/[\\/]/).pop();
  if (basename !== undefined && basename !== '') word = basename;
  return RTK_EXE_NAMES.has(word.toLowerCase());
}

/**
 * True when every segment of `command` already invokes rtk, so rewriting it
 * would only ask rtk to echo the line back.
 *
 * Upstream guard this parallels (`src/discover/registry.rs`; the line numbers below
 * are rtk 1.3.0 — in the `24ff2267` snapshot that shipped 1.2.1 the same two sites
 * sat at `:832` / `:2004`, and on the older `bd7f87e` checkout at `:836` / `:2008`;
 * the guard text is byte-identical in all three, so the widening below still holds):
 *   - single-command entry `:1050` — `!has_compound && (trimmed.starts_with("rtk ")
 *     || trimmed == "rtk")` returns `trimmed` unchanged;
 *   - compound-segment entry `:2224` — the same `starts_with("rtk ") || == "rtk"`
 *     test, applied per segment.
 * So upstream is case-sensitive, literal-only, does not reduce a path to its
 * basename, and never short-circuits a compound line as a whole.
 *
 * Segment-aware on purpose: `ls -la && rtk git status` must still reach rtk,
 * because its first segment deserves a rewrite. Bare `startsWith('rtk ')`
 * missed the qualified/quoted/case-variant spellings; a whole-string
 * `includes('rtk ')` test would skip the mixed line above. All-rtk compounds
 * (`rtk git status && rtk git log`) are skipped here safely: every segment hits
 * the `:2004` guard and upstream answers exit 1 with no rewrite (spec §③).
 *
 * Deliberately wider than upstream on three axes (upstream's own test is the narrow
 * literal one quoted above; this recogniser accepts more spellings as "already rtk").
 * Each widening only ever
 * skips a spawn that upstream would have answered with exit 1 — i.e. it can never
 * lose a rewrite, because rtk rewrote nothing there to begin with:
 *   - case-insensitive (`RTK git status`, `Rtk Git Status`, `RTK.EXE ...`) —
 *     upstream exits 1 on the literal-only test (spec §③ row 大小写变体).
 *   - basename-normalised (`./rtk ...`, `/usr/local/bin/rtk ...`, `rtk.exe ...`,
 *     `C:/Users/.../rtk.exe ...`, `"rtk" ...`) — upstream exits 1 for every one
 *     of these spellings, since it never resolves a path (spec §③ rows 相对路径 /
 *     POSIX 绝对路径 / rtk.exe).
 *   - `FOO=1` / `RTK_DISABLED=1` env prefixes stripped — upstream matches the raw
 *     first word and exits 1 (spec §③ row env 前缀).
 * The prefixes it deliberately does NOT read through are the transparent wrappers
 * `uv run`, `timeout`, `time`, `nice`, `noglob`, `command`, `builtin`, `exec`,
 * `nocorrect` (upstream tables `ROUTABLE_WRAPPER_PREFIXES` `registry.rs:1435`,
 * `SHELL_KEYWORD_PREFIXES` `:1439`, `PROCESS_WRAPPERS` `timeout`/`time`/`nice`,
 * depth cap `MAX_PREFIX_DEPTH = 10` `:1581`). Those keep their own first word here,
 * so the line goes to rtk, which is required — rtk peels the wrapper and rewrites
 * the inner command (`uv run pytest` -> `uv run rtk pytest`, spec §⑤).
 * Their rtk-inner forms
 * (`uv run rtk git status`, `timeout 30 rtk git status`, `time git status`-style
 * variants, `noglob/command/exec/nocorrect rtk ...`) are exit 1 upstream after the
 * peel reaches the guard (spec §⑦.1), so skipping those would be safe too — but
 * returning false costs one spawn and keeps the recogniser honest.
 *
 * Whitespace is the one axis where a wider test is wrong, so it short-circuits
 * first: upstream compares the *trimmed* line and echoes the trimmed string back,
 * so `"  rtk git status"`, `"rtk git status "`, `"\trtk git status"`, `" rtk"` and
 * `"rtk "` are all exit 3 + a rewritten string that differs from the input
 * (spec §② last bullet; it was the single divergence §③ found). Those must reach
 * rtk so the normalised form is adopted instead of silently skipped.
 *
 * Still a fast path, not a complete recogniser: it does not read through a wrapper
 * (`sudo rtk ...`, `powershell -c "rtk ..."`), a quoted env value
 * (`FOO="a b" rtk ...`), an assignment whose name collides (`rtk=1 ls`), a CRLF
 * line break, or a `#` comment. Those return false and simply get rewritten once
 * more, which is harmless because rtk exits 1 on a first word it does not
 * recognise — so that side leans on upstream's tolerance and needs revisiting if
 * rtk ever starts rewriting through `sudo`/`powershell`.
 */
export function isRtkInvocation(command) {
  const text = String(command);
  // Leading/trailing whitespace must reach rtk, never be skipped: rtk compares the
  // trimmed line and echoes the trimmed form, so `"  rtk git status"` is exit 3 +
  // `"rtk git status"` — a genuine rewrite. Skipping it here would swallow that
  // normalisation (the one place this fast path disagreed with upstream).
  //
  // The edge class is Rust's `char::is_whitespace`, not JS `String.prototype.trim`:
  // the two differ by exactly U+0085 NEL, which Rust trims and JS does not. Measured:
  // `"rtk git status\u0085"` -> rtk exit 3 + `"rtk git status"` (a real rewrite),
  // so a plain `.trim()` comparison would skip it and lose the normalisation.
  // `\s` covers the rest of Rust's set (TAB..CR, SP, NBSP, Zs, U+FEFF).
  if (/^[\s\u0085]|[\s\u0085]$/.test(text)) return false;
  const segments = splitSegments(text);
  return segments.length > 0 && segments.every(isRtkSegment);
}

/**
 * Ask rtk for the rewritten form of `command`.
 * Resolves the rewritten command string, or null when the command must run
 * unrewritten (no equivalent / rtk unavailable / timeout / any failure).
 *
 * Exit-code contract (`src/hooks/rewrite_cmd.rs` in rtk 1.3.0: `run()` starts at
 * `:91` and the exit branches sit at `:111-124`; 1.2.1 carried the same text at
 * `:110-125`, unchanged since 0.50.0 — mirrored in `rtk rewrite --help`):
 * 0 = rewritten, allow rules cover every command; it is also what an
 * `RTK_REWRITE_HOST=openclaw` host reports where the default is 3 (`claude`,
 * `codex`, `pi`, `hermes`, `omp`, `opencode` and unset all stay 3), so both codes
 * have to be accepted;
 * 3 = rewritten, host must confirm (the normal case — no rules configured);
 * 1 = nothing rewritten, run unchanged; 2 = a deny rule matched. 0 and 3 both
 * carry the line on stdout, and rtk does NOT suppress identity rewrites, so the
 * caller must compare against the original.
 *
 * Exit 2 is the one code whose stdout is never a command: rtk's own Rewrite help
 * documents that a printed message there is an rtk pipeline-rule denial or routing
 * note ("block it with that message"). A plain deny prints nothing --
 * rewrite_cmd.rs:122 is the only process::exit(2) in the tree, and that branch has
 * no print before it -- but a pipeline rule can, so this plugin discards exit-2
 * stdout unconditionally and runs the original.
 * Node's execFile puts the child's exit code on err.code as a number with
 * err.exitCode undefined; spawn failures like ENOENT put a string there —
 * hence the Number(err.code) checks.
 */
function rtkRewrite(command) {
  return new Promise((resolve) => {
    execFile(
      RTK_BIN,
      // `--` unconditionally: that is the upstream delegate contract, not just a
      // leading-dash fix. All six official delegates pass it on every call
      // (`hooks/claude/rtk-rewrite.sh:59`, `.claude/hooks/rtk-rewrite.sh`,
      // `hooks/cursor/rtk-rewrite.sh`, `hooks/hermes/rtk-rewrite/__init__.py`,
      // `hooks/pi/rtk.ts`, `openclaw/index.ts`; asserted in
      // `tests/rewrite_delegates_test.rs`), and rtk's own help example reads
      // `rtk rewrite -- "$CMD"` (`src/lib.rs:1102` in rtk 1.3.0). Measured on
      // 1.3.0: for non-dash commands the `--` is inert (`git status` -> exit 3 +
      // `rtk git status` with or without it), so this only removes a branch.
      //
      // It also keeps clap from eating a leading-dash command as its own flag:
      // `rtk rewrite -h` would print help on stdout and exit 0, and that text
      // would then be handed to the shell as if it were a rewritten command.
      ['rewrite', '--', command],
      { timeout: REWRITE_TIMEOUT_MS, windowsHide: true },
      (err, stdout) => {
        const out = String(stdout || '').trim();
        if (!err) {
          resolve(out || null);
          return;
        }
        if (err.code === 'ENOENT') {
          if (!missingWarned) {
            missingWarned = true;
            warn(`'${RTK_BIN}' not found on PATH; commands run unrewritten`);
          }
        } else if (err.killed) {
          warn(`rewrite timed out after ${REWRITE_TIMEOUT_MS}ms; running command unrewritten`);
        } else if (Number(err.code) === 1) {
          // No rewrite: silent pass-through.
        } else if (Number(err.code) === 2) {
          // Deny rule matched. Anything on stdout is a pipeline-rule message,
          // never a command line, so it must not be handed to the shell.
        } else if (Number(err.code) === 3 && out) {
          // 3 = rewritten, approval deferred to the host. The normal case.
          resolve(out);
          return;
        } else {
          warn(`rewrite exited ${err.code ?? 'unknown'} with no output; running command unrewritten`);
        }
        resolve(null);
      },
    );
  });
}

/**
 * The platform-mapped subclass. On win32 this extends SandboxPwshExecutor;
 * on linux/darwin it extends SandboxBashExecutor. The execute() override is
 * byte-identical for both — the rewrite is pure text handling, and both base
 * classes consume the same spec shape ({...spec, command}).
 */
/**
 * Report one rewrite to the in-memory session ledger.
 *
 * Swallows everything: `spec.dshEnv` is a frozen object supplied by the caller and
 * the ledger is plain JS, but accounting must never be able to fail a command. The
 * outer try/catch is redundant on purpose — recordRewrite() already guards itself.
 */
function recordSessionRewrite(spec, rewritten) {
  try {
    const sessionId = spec.dshEnv?.[SESSION_ID_KEY];
    recordRewrite(typeof sessionId === 'string' ? sessionId : '', {
      from: spec.command,
      to: rewritten,
      workdir: spec.workdir,
    });
  } catch (err) {
    warn(`session stats skipped (${err?.message ?? err})`);
  }
}

export default class RtkShellExecutor extends ExecutorBase {
  async execute(spec) {
    // This plugin's own global kill switch (rtk itself has no equivalent
    // environment variable — only the `RTK_DISABLED=` command-text prefix).
    if (process.env.RTK_DISABLED === '1') return super.execute(spec);
    // Never rewrite an rtk invocation (recursion guard).
    if (isRtkInvocation(spec.command)) return super.execute(spec);
    // Only the rewrite is fail-open. super.execute stays outside the try:
    // an AbortError from a cancelled call, or a SandboxUnavailableError from a
    // confinement runner that never came up, must reach the caller unchanged.
    // Swallowing those would both run a cancelled command and downgrade a
    // sandbox failure to a warning — and the fallback below would submit the
    // command a second time.
    let rewritten = null;
    try {
      rewritten = await rtkRewrite(spec.command);
    } catch (err) {
      warn(`rewrite failed (${err?.message ?? err}); running command unrewritten`);
    }
    // rtk does not suppress identity rewrites, so this comparison is the only
    // thing standing between us and re-running the same command text.
    if (rewritten && rewritten !== spec.command) {
      log(JSON.stringify(spec.command), '->', JSON.stringify(rewritten));
      // Accounting only. Never awaited, never throws, never changes what runs.
      recordSessionRewrite(spec, rewritten);
      // Spread keeps workdir/timeoutMs/signal/stdin/env and the sandbox
      // policy fields resolve() stamped; only the command text changes.
      return super.execute({ ...spec, command: rewritten });
    }
    return super.execute(spec);
  }
}
