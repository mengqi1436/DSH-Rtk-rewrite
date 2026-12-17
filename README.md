# dsh-pwsh-rtk-rewrite

**English** | [中文](./README_zh.md)

> **⚠️ Unmaintained / Deprecated**
>
> This repository (`dsh-pwsh-rtk-rewrite`) is no longer maintained. It receives no new
> features, bug fixes, or upstream compatibility updates. Existing npm releases remain
> installable, but compatibility with future DeepSeek Harness (DSH) or rtk releases is
> not guaranteed.

A native [rtk](https://github.com/rtk-ai/rtk) bridge plugin for DeepSeek Harness (DSH):
it replaces the platform's default shell executor with an rtk-rewriting subclass, so
**every shell command is transparently rewritten through `rtk rewrite "<cmd>"`
before execution** — pwsh on Windows, bash on Linux/macOS — letting rtk's compact
output format save tokens on every tool call.

Verified on a real machine (2026-09-25, dsh 0.1.7-rc.2 + rtk 0.50.0 + Node v24.19.0):

```
[rtk-rewrite] "git status" -> "rtk git status"
[rtk-rewrite] "cat E:\\CLI\\dsh-web.log" -> "rtk read E:\\CLI\\dsh-web.log"
# Even compound commands are rewritten segment by segment:
"cat a.log; git status; grep -c x b.log"
  -> "rtk read a.log; rtk git status; rtk grep -c x b.log"
```

`rtk gain` climbs in real time as commands run (experiment: Total commands 10274 → 10277,
matching the 3 rewrite log lines in dsh-web.log one to one).

Re-confirmed on this machine 2026-11-08 (Windows 11 10.0.26300 + rtk 1.1.0 + Node
v26.13.0 + DSH desktop 0.2.2-rc.1): the exit-code contract is unchanged, and the whole
command-family table below was measured with `rtk rewrite` on that same day.

**Multi-platform since v1.2.0**: on Linux/macOS the plugin subclasses
`SandboxBashExecutor` (`@deepseek-ai/dsh-bash-sandbox`), mirroring the kernel's own
shell selection (`dsh-settings`: `win32 ? pwsh-sandbox : bash-sandbox`) and the base
bundle's two platform-guarded executor lines. The bash-side behaviour is locked by
test group I (22 checks: base-class resolution, rewrite pipeline, recursion guard,
fail-open, spec passthrough), run through the real module-loading path per platform.

**No allow-list, no per-command config, nothing to register.** The plugin forwards the
whole command string to `rtk rewrite` and uses whatever rtk returns, so coverage equals
**whatever your installed rtk knows** — all 12 command families (see
[Supported command families](#supported-command-families)) work the day the plugin is
installed, and every command family rtk adds later works without a plugin update.

## Supported command families

rtk groups its filters by ecosystem under `src/cmds/`
([upstream layout](https://github.com/rtk-ai/rtk/tree/develop/src/cmds)): 11 ecosystem
directories plus the language-agnostic `system` bucket, 12 families in total (the
directory listing and `src/cmds/mod.rs` agree: `cloud dotnet git go js jvm php python
ruby rust scala system`). The table lists what each family rewrites; every entry below
was verified on this machine by running `rtk rewrite` and checking for a non-empty
rewrite.

| Family | Representative commands that get rewritten |
|--------|--------------------------------------------|
| **cloud** | `aws …`, `docker ps`, `kubectl get`, `oc get`, `curl`, `wget`, `psql`, `gcloud`, `helm`, `terraform plan`, `tofu plan`, `pulumi preview`, `ansible-playbook`, `rsync`, `sops`, `iptables`, `systemctl status`, `ping`, `skopeo`, `ssh`, `brew install`, `composer install`, `liquibase` |
| **dotnet** | `dotnet build`, `dotnet restore` |
| **git** | `git status/log/diff/show/add/commit/checkout/push/pull/branch/fetch/stash/worktree/ls-tree`, `gh pr/issue/run/repo/api/release`, `glab mr/issue/ci/pipeline/api/release`, `gt …`, `jj …` (since rtk 1.4.0, `jj log` with `-p`/`-s`/`--stat`/`--summary`/`--git`/`--patch` passes through unrewritten), standalone `diff` |
| **go** | `go test/build/vet`, `golangci-lint run` |
| **js** | `npm`/`pnpm`/`npx`/`bun`/`bunx`/`deno` invocations, `tsc`, `eslint`/`biome`/`lint`, `prettier`, `next build`, `ng build`, `jest`, `vitest`, `playwright`, `prisma` |
| **jvm** | `mvn`/`./mvnw`/`mvnd`, `./gradlew`/`gradle` |
| **php** | `php artisan …`, `php -l`, `phpunit`, `phpstan analyse`, `pest`, `paratest`, `ecs`, `pint`, `phpt` |
| **python** | `pytest`, `python -m pytest`, `ruff check/format`, `mypy`, `python -m mypy`, `pip list/outdated/install/show`, `uv run/sync/pip install`, `sqlfluff lint`, `poetry install/lock/update`, `basedpyright` |
| **ruby** | `bundle install/update`, `rake test`, `rails test`, `rspec`, `rubocop` |
| **rust** | `cargo build/test/clippy/check/fmt/install` |
| **scala** | `sbt test/testOnly/testQuick/compile/run/clean/assembly/package` |
| **system** | `cat`/`head`/`tail` (→ `rtk read`), `grep`, `rg`, `ast-grep`, `ls`, `find`, `tree`, `wc`, `diff`, `ctest`, `du`, `df`, `ps`, `stat`, `jq`, `just`, `make`, `mix`, `pio run`, `quarto render`, `task`, `turbo`, `trunk build`, `nx`, `yamllint`, `shellcheck`, `markdownlint`, `hadolint`, `gcc`, `ty`, `nix search` (only `nix [flags] search`; `nix build`/`nix eval`/`nix shell` stay exit 1 — added in rtk 1.3.0) |

Beyond the 12 source families, rtk also ships TOML-defined filters
(`src/filters/*.toml`, 62 of them upstream). They go through the same
`rtk rewrite` entry point, so they need no plugin change either.

Commands with no rtk equivalent exit 1 and run untouched. In practice that means
**pwsh cmdlets and shell builtins**: `Get-ChildItem`, `Get-Process`, `Write-Output`,
`echo`, `env`, plus anything rtk deliberately leaves alone (`sudo …`, commands with a
write redirect such as `git status > out.txt`, `gh` with `--json`, `cat` with flags other
than `-n`). That is expected: no equivalent means no savings, not a failure.

### Transparent prefixes rtk peels through

rtk **strips a wrapper prefix, rewrites the inner command, and puts the prefix back**.
That is rtk-side behaviour (upstream constants `ROUTABLE_WRAPPER_PREFIXES`,
`SHELL_KEYWORD_PREFIXES`, `PROCESS_WRAPPERS`; the peel depth cap is
`MAX_PREFIX_DEPTH = 10`); the plugin hands rtk the whole command and does no prefix
handling of its own. Measured on rtk 1.2.1, re-measured row by row on rtk 1.3.0
(2026-11-30) — every row below reproduces identically:

| Input | Measured output |
|-------|-----------------|
| `uv run pytest` | exit 3 → `uv run rtk pytest` |
| `timeout 30 git status` | exit 3 → `timeout 30 rtk git status` |
| `time git status` | exit 3 → `time rtk git status` |
| `nice git status` | exit 3 → `nice rtk git status` |
| `noglob git status` / `command git status` / `builtin git status` / `exec git status` / `nocorrect git status` | exit 3 → prefix kept, inner command gets `rtk` |
| `direnv exec . git status` | **exit 1** (`direnv exec` is not in the built-in table, no rewrite) |

The plugin does **not** misread these as "already an rtk invocation":
`isRtkInvocation` returns false for `uv run rtk git status`,
`timeout 30 rtk git status`, `time rtk git status`, `nice rtk git status` and
`noglob/command/builtin/exec/nocorrect rtk git status` (measured one by one). Skipping
them would gain nothing either — after peeling the prefix rtk finds `rtk` inside and falls
into its identity guard, and every one of those shapes measures **exit 1**.

## Compatibility

**`@deepseek-ai/dsh-bash-sandbox`** (the Linux/macOS base, since v1.2.0): the bash
sandbox executor is the structural twin of the pwsh one — `SandboxBashExecutor`
extends `LocalBashExecutor`, exposes the same `execute(spec)` override point and
`resolve()` policy stamp, and `LocalBashExecutor.execute` is literally
`executeArgv(spec, ["bash", "-c", spec.command])` (verified against the 0.2.2-rc.3
kernel sources inside the desktop asar; `dsh-base/cordis.patch.yml` registers both
executor lines with `disabled: !!js` platform guards). The bash peer range is
`>=0.2.0-rc.1 <0.3.0-0` — 0.2.2-rc.3 satisfies it with `includePrerelease` and the
default semver semantics correctly reject it, the same property the pwsh peer has.

**0.2.0** (verified 2026-09-29): `@deepseek-ai/dsh-pwsh-sandbox@0.2.0-rc.1`'s
`lib/index.js` is **byte-identical** to `0.1.7-rc.2` (252 lines, 0 diff). The
`SandboxPwshExecutor` named export, the `execute(spec)` signature, and the resolve()
policy-stamp layer are all unchanged — this plugin needs **no code change**;
peerDependencies was widened to `>=0.2.0-rc.1 <0.3.0-0` (since v1.1.0).

**0.2.0-rc.2** (verified 2026-09-30): `@deepseek-ai/dsh-pwsh-sandbox@0.2.0-rc.2`'s
`lib/index.js` is **byte-identical** to `0.2.0-rc.1` (same SHA256 `BED19D2C…`, 252
lines, 0 diff). The only in-package changes are version numbers in `package.json`
(rc.1 → rc.2) — the persistent-PowerShell fix in rc.2 ("command-end detection fails
when the completion status is followed by a space, losing exit codes or leaking
internal markers") lives in the dsh kernel, not in this sandbox package. The
`dsh-pwsh-sandbox` copy bundled inside the desktop 0.2.0-rc.2 `app.asar` was also
extracted and compared: byte-identical to the npm rc.2 (same SHA256).

**0.2.1** (verified 2026-10-17): `@deepseek-ai/dsh-pwsh-sandbox@0.2.1-rc.2`'s
`lib/index.js` is **byte-identical** to `0.2.0-rc.2` (same SHA256 `BED19D2C…`,
0 diff) — the whole 0.2.1 line so far touched only README/locale/package.json
metadata. The desktop 0.2.1-rc.1 `app.asar` was extracted and bundles the same
byte-identical copy; the `pwsh-sandbox` cordis line is still present in the
kernel, and the upstream changelog (v0.2.1-rc.1/rc.2) contains no
shell-executor or patch-mechanism breaking changes. This plugin needs **no
code change**; the existing peer range `>=0.2.0-rc.1 <0.3.0-0` already covers
0.2.1-rc.1/rc.2, and `test.js` loaded the devDependency copy of `0.2.1-rc.2` under
bare node to keep exercising the subclassing contract (that pin has since moved to
`0.2.1-rc.3`, see the next entry).

**0.2.1-rc.3** (verified 2026-10-24): `@deepseek-ai/dsh-pwsh-sandbox@0.2.1-rc.3`'s
`lib/index.js` is **byte-identical** to `0.2.1-rc.2` (same SHA256 `BED19D2C…`, 252
lines, 0 diff); the only in-package diff is `package.json` — the package version and
its internal dependency pins (rc.2 → rc.3). The upstream
[dsh-v0.2.1-rc.3](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.1-rc.3)
changelog carries no shell-executor or patch-mechanism breaking changes: a full tree
diff against `dsh-v0.2.1-rc.2` shows `packages/shell/**`, `packages/sandbox/**` and
`packages/subprocess/**` touching only their `package.json` versions (no source
files), and the patch-grammar file `packages/bundle/base/cordis.patch.yml` is
identical across the two tags (the only `cordis.patch.yml` change is one added UI
entry-customization line in the web bundle). This plugin needs **no code change**;
the existing peer range `>=0.2.0-rc.1 <0.3.0-0` already covers 0.2.1-rc.3 under
DSH's `semver.satisfies(..., { includePrerelease: true })` check. At the time of this
check `test.js` still loaded the devDependency copy of `0.2.1-rc.3`; the suite has since
moved to a stubbed host package injected through `DSH_INSTALL_PACKAGE_JSON`, so it no
longer depends on that pin being installed. This entry was verified by comparing
the npm packages and the upstream repository trees — no desktop re-installation test
was run for it.

**0.2.2-rc.1** (verified 2026-11-08, against upstream `master` HEAD `fcc0ad4`): no
breaking change on any of the four contract surfaces this plugin depends on.
`packages/shell/shell/src/types.ts` — `ShellExecRequest`, `ShellExecSpec` (same ten
fields, same nullability), `ShellRunResult`, `ShellProcess`, `ShellExecution`,
`ShellSandboxInfo`, `ShellExpiryPolicy` — is field-for-field identical to 0.2.1-rc.5;
`SandboxPwshExecutor` still extends `PwshLocalExecutor` with `execute(spec)` as an
`override` (not `final`), still runs its three branches (`danger-full-access` /
confined / `confined === undefined`), and still memoizes the result handle in place;
`packages/shell/pwsh-sandbox` and `packages/shell/pwsh-local` keep their `Config`
fields, `resolve` logic, `argv()` (including the encoding preamble) and `onProcessDone`
signature. The patch grammar is unchanged — the base bundle's
`- id: pwsh-sandbox` line is still there, so the id-target still lands. The plugin stays
correct with **no code change**; the peer range `>=0.2.0-rc.1 <0.3.0-0` covers
0.2.2-rc.1 as well (verified with the same `satisfies(..., { includePrerelease: true })`
semantics DSH uses). Two caveats stated plainly: the local checkout of the upstream
repo is a `--depth 1` shallow clone with no per-package CHANGELOGs, so this comparison
was made file-by-file against the sources at `master` rather than against a commit
range.

**0.2.2-rc.5** (verified 2026-11-20, byte-level npm package comparison): the desktop
kernel has moved to `dsh 0.2.2-rc.5` and both sandbox packages this plugin builds on
show **zero code difference**: `@deepseek-ai/dsh-pwsh-sandbox@0.2.2-rc.5`'s
`lib/index.js` is **byte-identical** to `0.2.1-rc.3` (same SHA256 `bed19d2c…`, 252
lines, 0 diff), and `@deepseek-ai/dsh-bash-sandbox@0.2.2-rc.5` is likewise
**byte-identical** to `0.2.2-rc.3` (same SHA256 `0f788f99…`). The
`SandboxPwshExecutor` / `SandboxBashExecutor` named exports, the `execute(spec)`
override point and the `resolve()` policy stamp are all retained. The plugin needs
**no code change**; the peer range `>=0.2.0-rc.1 <0.3.0-0` covers 0.2.2-rc.5.

`devDependencies` is aligned to `0.2.2-rc.5` as well, with `@deepseek-ai/cordis@4.1.0`
added explicitly. That addition is required: rc.5 tightens its peer to
`@deepseek-ai/cordis ~4.1.0` (this repo had 4.0.5) and npm does not auto-install the
peers of a devDependency, so bumping the sandbox alone fails with ERESOLVE. With it,
`npm install` resolves cleanly and the lockfile lifts `dsh-pwsh-sandbox` plus its
internal deps (`dsh-shell`, `dsh-pwsh-local`, `dsh-sandbox`, `dsh-sandbox-policy`,
`cordis`, `cosmokit`, …) onto the same version line as the 0.2.2-rc.5 desktop kernel —
local dev reference and runtime kernel now match exactly. Those entries still serve
local type/debug reference only and never runtime resolution of the published package
(the suite injects a stub host package via `DSH_INSTALL_PACKAGE_JSON`, so CI runs with
no `node_modules`).

**0.3.0-rc.3** (verified 2026-12-17, byte-level/source npm package comparison):
`@deepseek-ai/dsh-pwsh-sandbox@0.3.0-rc.3` and `@deepseek-ai/dsh-bash-sandbox@0.3.0-rc.3`
ship a `lib/index.js` **byte-identical** to `0.2.2-rc.5`; the only in-package changes are
`package.json` version pins (cordis `~4.2.1`, internal packages `0.3.0-rc.3`). The
inherited `dsh-pwsh-local` only adds a `program` getter and comment edits — `execute` /
`argv` / `resolve` are unchanged; `dsh-shell` adds an optional `program` getter
(`undefined` by default) with `ShellExecSpec` / `ShellExecution` fields unchanged.
`dsh-subprocess` source is unchanged; `dsh-subprocess-local` only reworks PATH
executable probing, keeping the `spawn` signature and behavior.
`dsh-base/cordis.patch.yml` still carries the `pwsh-sandbox` / `bash-sandbox` lines with
the same platform guards, so the id-target still lands. `dsh-tools` keeps the
`tools/pre-execute` signature `(exec, next)` and `ToolExecution.name/arguments/agent`;
`dsh-session-store` still provides the `sessions` service with `get(id)` and keeps
`header.cwd/parentSession/origin/delegationDepth`. On the client,
`conversation.composer.dock`, `ctx.slots.inject/register` and
`ctx.locale.register(ns, locale, dict)` keep their signatures.

One host fence migrated: 0.3.0's `connection` service drops `requestRejection(req)`, but
`webServer` routes gain a built-in `auth` policy (default `required`, decided by the
connection plugin through `webserver/authorize`; unauthenticated requests get
401/403/503). The plugin registers its route without `auth`, so on 0.3.0 the host
rejects unauthenticated requests by default, while 0.2.x still takes the plugin's
`requestRejection` branch. Both paths coexist and the plugin needs **no code change**.
peerDependencies widens to `>=0.2.0-rc.1 <0.4.0-0` (pwsh and bash alike), which covers
0.3.0-rc.3 under DSH's `satisfies(..., { includePrerelease: true })` semantics;
`devDependencies` aligns to `0.3.0-rc.3` with `@deepseek-ai/cordis@4.2.1`.

**Desktop adaptation** (verified and fixed on a real machine 2026-09-30, v1.1.3):
the desktop 0.2.0-rc.2 dsh kernel is packaged inside `resources\app.asar`; neither
the desktop profile's dependency chain nor the node-directory layouts can resolve the
kernel package, so the plugin's original four probe chains all missed → the
`rtk-pwsh-shell` service failed to load and the patch silently fell back to the
native shell (the assembly-layer patch declaration itself was correct — confirmed by
actually probing `loadProfileDirectory`). v1.1.3 adds a fifth **Electron desktop
layout probe chain** `<exe dir>\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh`,
which hits in the desktop main process (thanks to Electron's asar fs support);
at the time `node test.js` passed all 6 checks of that generation in the same shape (the
suite has since been rebuilt into the 8 groups listed under
[Verification](#verification), where the desktop-asar candidate is asserted structurally
in group H). After installing v1.1.3,
**restart the desktop app** and it works — no `DSH_INSTALL_PACKAGE_JSON` needed.

## Requirements

- **DeepSeek Harness ≥ 0.1.7 (including 0.2.0-rc.1 / 0.2.0-rc.2 / 0.2.1-rc.1 /
  0.2.1-rc.2 / 0.2.1-rc.3 / 0.2.2-rc.1 / 0.2.2-rc.5 / 0.3.0-rc.3)** desktop app
  (`dsh` CLI with the `dsh plugin` mechanism)
- **rtk with the `rtk rewrite` subcommand** on PATH (upstream reference hook states
  `Requires: rtk >= 0.23.0`; use the `RTK_BIN` environment variable to point at an
  alias or a non-PATH install). Contract verified against rtk 0.50.0, re-verified
  against 0.51.0 on 2026-10-03, re-verified against 1.1.0 on 2026-11-08,
  re-verified against 1.2.1 on 2026-11-20, and re-verified against 1.3.0 on
  2026-11-30, and re-verified against 1.4.0 on 2026-12-17: exit-code semantics
  unchanged throughout.
- Windows + PowerShell **or** Linux/macOS + bash: on win32 the plugin replaces the
  pwsh executor (`SandboxPwshExecutor`); on linux/darwin it replaces the bash
  executor (`SandboxBashExecutor`) — the same two base-bundle lines the kernel
  registers with mutually exclusive platform guards. Other shell tools are unaffected.

## rtk version compatibility

The plugin does not pin a narrow rtk window, because it consumes only the
`rtk rewrite` **process contract** (exit code + stdout) and never links against rtk
internals. That contract has been stable across every version probed:

| rtk version | Probed on | Result |
|-------------|-----------|--------|
| 0.50.0 | 2026-09-25 | exit 3 + stdout for a supported command, exit 1 + no output otherwise |
| 0.51.0 | 2026-10-03 | unchanged |
| 1.1.0 (this machine) | 2026-11-08 | unchanged; also the version the full command-family table above was measured on |
| 1.2.1 (this machine, then) | 2026-11-20 | unchanged; exit 3/1 semantics, identity pass-through, compound/pipeline rewriting and the `RTK_DISABLED=` prefix all reproduce. The v1.2.0→v1.2.1 changes are confined to cargo prefix routing, the proxy and hook integrity — the `rewrite` contract is untouched |
| 1.3.0 (this machine, then) | 2026-11-30 | unchanged. All four exit-code values keep their meaning (Allow 0 / Deny 2 / Ask 3 / Default 3 / Defer 1); the recursion guard text is byte-identical to 1.2.1 at `src/discover/registry.rs:1050` and `:2224`; `rtk gain -f json` still carries the same 8-field `summary` block. The one new route is `rtk nix` (matches `nix [flags] search` only). Every row of the prefix and identity-guard tables above re-measured identically |
| 1.4.0 (this machine, current) | 2026-12-17 | unchanged. All four exit-code values, identity pass-through, compound/pipeline rewriting and `RTK_REWRITE_HOST=openclaw` behave as on 1.3.0; `rtk gain -f json` keeps the same 8-field `summary`; `jj log -r 'all()'` and `nix search` are still rewritten. Behavior changes are filter-side only: `jj log` with `-p`/`-s`/`--stat`/`--summary`/`--git`/`--patch` now passes through via `exclude_command` (exit 1, not rewritten; 1.3.0 rewrote it), while log lines without a severity, grep-flag fallback and vitest 5 report parsing change rtk's output, not the `rewrite` process contract |

**The identity guard is a literal, case-sensitive match — a hard ceiling on the rtk side.**
rtk only treats a command as "already an rtk invocation" when the first word is literally
`rtk ` (case-sensitive, no path form, no `.exe` form). So all of the following are taken
as **ordinary commands** and measure **exit 1** (no rewrite):

| Input | Measured on rtk 1.2.1, identical on 1.3.0 and 1.4.0 |
|-------|------------------------------------------|
| `RTK git status` | exit 1 |
| `./rtk git status` | exit 1 |
| `rtk.exe git status` | exit 1 |
| `<absolute path to rtk> git status` (e.g. `C:/.../rtk.exe git status`) | exit 1 |
| `  rtk git status` (two leading spaces) | exit 3 → `rtk git status` (hits the guard after trim) |

This is the most commonly missed answer to "why was my command not rewritten": **write
rtk with a different case or with a path and rtk stops recognising it as an rtk
invocation**. The plugin's own check is wider than upstream (case, path, `.exe` and an
`ENV=x` prefix all count as an rtk invocation); the direction is "plugin skips → rtk
returns exit 1 anyway", so the conclusions agree and no rewrite is lost. The
**Behavioural parity** section below checks this case by case.

**`RTK_REWRITE_HOST` only lifts 3 to 0; it does not change the rewrite.** Probed with
`git status`:

| Value | Exit code |
|-------|-----------|
| unset / `claude` / `codex` / `pi` / `hermes` / `omp` / `opencode` | 3 |
| `openclaw` | 0 |

Under `openclaw`, `Get-ChildItem` still exits 1 (no equivalent, unchanged), and
`rtk git status` becomes exit 0 but still echoes `rtk git status` verbatim (the plugin
suppresses it by comparing the result against the input). Accepting both 0 and 3 is
therefore required, and the current implementation does.

**The "exit 2 with a message" row rests on upstream source and help text only; it could
not be produced on this machine.** There is no `~/.claude/settings*.json` and no
`~/.rtk/config.toml` here, so no pipeline rule refusal can be constructed and no sample
of "exit 2 + one message" was measured. The plugin discards stdout for it
unconditionally, runs the original command and stays silent — the conservative direction:
upstream help states that such a message is a refusal/routing notice and **not** a
command line, so adopting it would execute a notice as if it were a command.

The plugin itself is platform-agnostic: it consumes only the `rtk rewrite` **process
contract** (exit code + stdout), which is identical across the Windows, Linux and
macOS builds of the same rtk version. Linux-specific concerns (PATH on non-login SSH
shells, source builds for pre-AVX2 CPUs) are rtk-side and covered in
[Install / Uninstall](#install--uninstall).

**Upstream `develop` runs ahead of the release line and that is not a compatibility
problem.** At the 2026-11-20 check, upstream `develop` had advanced 147 commits past
`dev-1.2.0-rc.620` (`git describe` → `dev-1.2.0-rc.620-147-g24ff2267`), with the newest
build tag at `dev-1.3.0-rc.648`, while its own `Cargo.toml` still reads `0.49.0` and
`CHANGELOG.md` stops at `0.49.0` — three different numbering tracks (`dev-*` build tags,
release-please version, and the published installer version such as the local `1.2.1`).
They are **not** comparable semver, so "local 1.2.1 is behind 1.3.0-rc" is the wrong
reading. What matters is capability measured per command, and the local 1.2.1 already
implements the full contract (exit 3 semantics, identity pass-through, compound/pipeline
rewriting, `RTK_DISABLED=` prefix handling). Of those 147 commits,
`src/hooks/rewrite_cmd.rs`, `decision.rs` and `permissions.rs` have **zero changes** and
the `Rewrite` subcommand definition plus exit-code mapping in `src/lib.rs` are
line-for-line identical; the real work is in `src/discover/registry.rs` (cargo prefix
routing, exclusion matching by path) and docs — coverage, not the process contract this
plugin consumes.

**Command coverage grows with rtk, not with this plugin.** Every rewrite rule lives
inside the rtk binary (native rules in `src/discover/rules.rs` plus 62 TOML filters in
`src/filters/`). Upgrading rtk therefore widens coverage with **no plugin update**: the
plugin forwards whatever rtk returns and holds no rule list of its own. Likewise, a
plugin upgrade cannot add coverage on its own.

## How It Works

DSH's plugin system (cordis) lets a bundle replace service lines via a patch
declaration. Each context allows exactly one `ctx.shell` implementation, so the
patch does two things:

1. **Disable the platform's own executor lines**: `- id: pwsh-sandbox / disabled: true`
   and `- id: bash-sandbox / disabled: true` — each is already platform-gated by the
   kernel's base bundle (`dsh-base/cordis.patch.yml`), so disabling the off-platform
   one is an idempotent no-op
2. **Insert this plugin once per platform**: `insert:` with `id: rtk-pwsh-shell`
   (`disabled: !!js process.platform !== 'win32'`) and `id: rtk-bash-shell`
   (`disabled: !!js process.platform === 'win32'`) — the same package default export,
   resolved against the platform's base class

Once loaded, shell capability is provided by `RtkShellExecutor`, which extends
`SandboxPwshExecutor` on win32 and `SandboxBashExecutor` on linux/darwin:

```
execute(spec)
  ├─ RTK_DISABLED=1 ? ────────────────► run as-is
  ├─ command already an rtk invocation ? ──► run as-is (recursion guard)
  ├─ rtk rewrite "<cmd>" (5s timeout)
  │    ├─ exit 0 + stdout ──► super.execute({...spec, command: rewritten})
  │    ├─ exit 3 + stdout ──► super.execute({...spec, command: rewritten})
  │    ├─ exit 1            ──► no rtk equivalent (pwsh cmdlets etc.), silently run as-is
  │    ├─ exit 2            ──► rtk deny rule matched, run as-is
  │    ├─ ENOENT            ──► rtk not on PATH, warn once then run as-is
  │    └─ timeout/other     ──► run as-is
  └─ super.execute(spec)  (SandboxPwshExecutor / SandboxBashExecutor:
                           sandbox confine wraps the rewritten command)
```

### Failure safety

Every rtk-side outcome other than "here is a rewritten command" ends in the original
command running unchanged. This plugin never blocks, never denies, and never degrades
the sandbox:

| Situation | What the plugin does |
|-----------|----------------------|
| rtk not installed / not on PATH (ENOENT) | warns **once** per process, then runs the original command |
| rtk has no equivalent (exit 1) | silent pass-through — the normal case for pwsh cmdlets (`Get-ChildItem`, `Write-Output`) and for bash builtins/aliases rtk does not model (`echo`, `env`, `pwd`) |
| rtk deny rule matched (exit 2) | pass-through; permission decisions belong to the host, not to this plugin |
| rtk hangs past the 5 s budget | warns, kills the child, runs the original command |
| rtk exits with a code upstream does not define, or crashes | stdout is discarded and the original command runs — an unrecognised code is never trusted as a rewrite |
| the rewrite result is byte-identical to the input | treated as "no change", original command runs (the comparison is the last-line guard) |
| `RTK_DISABLED=1` in the environment | no rewrite at all, original command runs |

Sandbox semantics are **not** affected by any of the rows above: only
`execute(spec)` is overridden, `resolve()` (the sandbox policy stamp) is untouched, and
the fallback path calls `super.execute(spec)` with the untouched spec.

Only the four codes rtk actually defines can produce a rewrite. 0 and 3 carry the
command on stdout and are adopted; 1 and 2 are silent pass-throughs; anything else logs
a warning and runs the original command.

### Key Design Decisions

- **Platform mapping mirrors the kernel**: `resolveCorePackage()` returns
  `@deepseek-ai/dsh-pwsh-sandbox`/`SandboxPwshExecutor` on win32 and
  `@deepseek-ai/dsh-bash-sandbox`/`SandboxBashExecutor` otherwise — the same pair
  `dsh-settings` uses for its default and the same two base-bundle lines with
  mutually exclusive platform guards. Both packages ship in every kernel install
  (desktop asar and CLI alike), so one resolution chain serves both platforms; the
  platform is read once at import time (`RTK_TEST_PLATFORM` exists for the
  verification suite only).
- **Fail-safe**: any rewrite failure (rtk missing, no equivalent, timeout, error)
  runs the original command. Execution is never blocked or denied by this plugin —
  it is purely additive.
- **Sandbox semantics fully preserved**: only `execute(spec)` is overridden;
  `resolve()` (the sandbox policy stamp) is untouched. The spec is passed on as
  `{ ...spec, command: rewritten }`, keeping workdir/timeoutMs/signal/stdin/env and
  all sandbox fields intact. The sandbox confine wraps the **rewritten** command.
- **`spec.command` is the raw command**: the UTF-8 preamble is only prepended at the
  spawnSpec layer inside `PwshLocalExecutor` (lib/index.js), and `LocalBashExecutor`
  has no preamble at all — its `execute(spec)` is literally
  `executeArgv(spec, ["bash", "-c", spec.command])` — so the command text seen by
  `execute()` is safe to feed to `rtk rewrite` directly on both platforms.
- **The bundled package resolves from the dsh install itself**: the npm copy of
  `@deepseek-ai/dsh-pwsh-sandbox` often lags (or diverges from) the copy shipped
  inside the running host (the registry sat at 0.1.5-rc.3 for a long stretch; 0.2.0
  resumed publishing but the desktop bundle may still assemble a different rev), so
  the core package is declared as a peerDependency (for the market's host-aware
  compatibility discovery) while at runtime it is auto-probed in order:
  `DSH_INSTALL_PACKAGE_JSON` env var → normal dependency chain → Windows layout
  `<node dir>/node_modules/@deepseek-ai/dsh` → POSIX nvm layout
  `<node dir>/../lib/node_modules/@deepseek-ai/dsh` → Electron desktop layout
  `<exe dir>/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh`
  (since v1.1.3; fs is asar-transparent inside the desktop main process, verified hit).
- **rtk exit-code semantics** (verified with rtk 0.50.0, re-verified with 0.51.0 on
  2026-10-03 and 1.1.0 on 2026-11-08): the four codes are
  **0 = rewrite printed and allow rules cover every command**, **1 = nothing printed,
  no rewrite**, **2 = a deny rule matched, nothing printed**, **3 = rewrite printed and
  an ask rule matched or the allow rules do not cover every command** (including the
  no-rules case). The `--help` text has been misread as "exits 0 whenever there is a
  rewrite"; it is a conditional clause. **On a machine with no Claude permission rules
  — the normal case for a DSH desktop install — every rewritable command exits 3 with
  the command on stdout**, so a plugin that only accepts exit 0 would rewrite nothing.
  Codes 0 and 3 both mean "here is your rewrite"; 1 and 2 both mean "keep the original".
  A command already in rtk form comes back unchanged under 0 or 3, which is why the
  plugin also compares the result against the input. Node's `execFile` surfaces the
  child exit code on `err.code` (a number), while spawn failures (ENOENT) put a string
  there, so all checks go through `Number(err.code)` — true on Node 24 and 26 alike.
- **Recursion guard**: the plugin never rewrites a command that is already an rtk
  invocation, so `rtk rewrite` output can be handed back without rtk being asked to
  rewrite itself. rtk's own marker for "already rewritten" is a bare `rtk ` first word
  — case-sensitive, no path form, no `.exe` form — so the guard has to recognise the
  wider set of shapes a command can arrive in (`rtk`, `rtk.exe`, `RTK.EXE`, an absolute
  path to the binary, a quoted first word, an `ENV=x` prefix, and the same shapes in a
  later segment of a compound command). The byte-identical comparison above is kept as
  the last line of defence regardless of how the command was recognised.
- **`RTK_DISABLED=1` is honored at the plugin's JS layer only** (index.js checks it
  before rewriting, which is why it is documented under [Disabling](#disabling) as this
  plugin's own switch). rtk's own `RTK_DISABLED` handling is different: it applies when
  the variable appears as an **env prefix inside the command text**
  (`RTK_DISABLED=1 git status`), where rtk exits 1 with a one-line stderr warning.
  Setting `RTK_DISABLED=1` as a **process environment variable** does not disable
  `rtk rewrite` — verified: `RTK_DISABLED=1 rtk rewrite "git status"` still prints
  `rtk git status` and exits 3.

## Install / Uninstall

**Prerequisite**: DSH desktop **0.2.0-rc.2+** bundles the `dsh` command — click
**"Manage dsh command"** in the desktop menu bar to install it; no separate
Node/pnpm needed.

**Install** (pin the exact version: `@latest` gets rolled back to an older release
by the release-age check):

```powershell
dsh plugin --profile desktop add dsh-pwsh-rtk-rewrite@1.1.7 --registry=https://registry.npmjs.org/
```

> Versions come from CI, which patch-bumps and publishes on every push to `main`,
> so the number above can trail the newest release. If the install fails with a
> 404, run `npm view dsh-pwsh-rtk-rewrite version` and pin that exact version instead.

**Uninstall**:

```powershell
dsh plugin --profile desktop remove dsh-pwsh-rtk-rewrite
```

You can also install it from the DSH built-in plugin market
([dshmarket](https://github.com/dsh-market/dsh-market)). Restart the desktop app /
start a new session after installing (replacing installed code needs a restart to
load the new module).

**Kernel package resolution**: the desktop dsh kernel is packaged inside the install
directory's `app.asar` (on Windows e.g. `E:\Tool\DSH\resources\app.asar\dsh\`), and
neither the desktop profile's dependency chain nor the node-directory layouts can
find it. **Since v1.1.3 the plugin ships an Electron desktop layout probe chain that
hits the `app.asar` kernel package automatically inside the desktop process — no
configuration needed.** Older versions (≤ 1.1.1) silently fall back to the native
shell on desktop because resolution fails (symptom: plugin installed but rtk never
fires); the manual workaround was setting `DSH_INSTALL_PACKAGE_JSON` in the
**desktop process environment** to
`<desktop install dir>\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh\package.json`.
Upgrading to v1.1.3 removes the need for that variable.

**Linux / macOS (DSH CLI profiles, e.g. a headless server)**: install and pin the
same way (`dsh plugin --profile <name> add dsh-pwsh-rtk-rewrite@<exact version>
--registry=https://registry.npmjs.org/`) and restart the harness; the bash side
(`rtk-bash-shell` line) takes over automatically. Two Linux-specific notes: SSH
`exec` channels are non-login shells that may not source `~/.profile`, so when the
harness is launched from such a context set `RTK_BIN` to the absolute rtk path
(e.g. `/home/<you>/.local/bin/rtk`); and rtk's official Linux builds target a newer
x86-64 baseline (AVX2), so on older CPUs build rtk from source per upstream
INSTALL.md (verified working on a Pentium G2020 / Ivy Bridge box with rtk 1.2.0).

**Verify**: after restarting the desktop app, run a command rtk definitely knows
(e.g. `git status`) and check that `rtk gain`'s Total commands count climbs — or look
for rtk's compact format in the tool output.

**Effective**: the desktop app is the same Windows + pwsh environment, so the plugin
works as usual; **restart the desktop app** after installation.

## Stats readout (below the composer)

The plugin renders one line of rtk savings directly below the composer card, e.g.:

```
rtk  18 cmds · saved 2.1K tokens (23.8%)
```

**It does not parse `rtk gain` output.** It reads rtk's own history database at
`<rtk data dir>/history.db` (Windows `%LOCALAPPDATA%\rtk\history.db`; elsewhere
`$XDG_DATA_HOME/rtk/history.db` or `~/.local/share/rtk/history.db`). `rtk gain` is only
a read-only projection of that table: it reports one aggregate, does not split by
project, and a plain `-f json` carries a single `summary` block (8 fields, unchanged in
rtk 1.3.0; `-f json --history` additionally emits `output_accounting`, `commands[]` and
`recall_events[]`, each capped at 100 rows — the plugin deliberately reads the table
instead, so no cap applies to it). The table itself carries
`project_path` and per-row `saved_tokens`, so "how much did this project save, over how
many commands" is one SQL query.

- **What the numbers mean**: `saved` is rtk's recorded saving; the percentage is over
  "what would have entered the context" = actual output + saved. The project scope is
  shown when it has rows, otherwise the global scope is.
- **Where it goes**: the official `conversation.composer.dock` seat
  (`@deepseek-ai/dsh-client-ui-conversation` declares it `kind: 'list'`,
  `scope: 'session'` in `slots.ts`; `InputBar.tsx` renders it in the very slot where the
  host draws its own context-occupancy meter). `order: 5` places it after the host's own
  stats (`order: 0`).
- **Data path**: the same-origin route `/rtk-stats/api/summary?sessionId=…`, reading
  `history.db` over a read-only connection, and it must pass the host's connection
  fence first: on 0.2.x the plugin calls `ctx.connection.requestRejection(req)` itself
  (since 0.2.0-rc.1 plugin prefix routes are not authenticated by the host); 0.3.0
  removes `requestRejection` and instead `webServer` routes carry a built-in `auth`
  policy (default `required`, decided by the connection plugin through
  `webserver/authorize`) that rejects unauthenticated requests on the host side. The
  plugin registers without `auth`, so both host generations keep the fence.
- **Every failure is soft**: missing database, missing `node:sqlite` (Node < 22.5), a
  host without the seat, a route that never mounted — the readout simply does not
  render, and command rewriting/execution is untouched.
- **When it stays hidden**: with no rows for either scope the whole line is omitted, so
  an empty row never pushes the host's own session stats down.
- **Turning it off**: override the `rtk-stats` line in the profile patch with
  `disabled: true`; rewriting is unaffected.

## Disabling

- **Single command**: environment variable `RTK_DISABLED=1` — this is the plugin's own
  JS-layer switch, checked before the rewrite is attempted. Note the asymmetry
  documented above: rtk itself only honors `RTK_DISABLED=` when it appears as an env
  prefix **inside the command text**, not as a process environment variable.
- **Custom rtk binary**: `RTK_BIN=/path/to/rtk` (or `RTK_BIN=rtk.exe`) points the
  plugin at an rtk that is not on PATH — a different version, a nightly build, or a
  wrapper script. The plugin spawns exactly that path; no other configuration changes.
- **Whole line**: in the profile patch, override the `rtk-pwsh-shell` (Windows) or
  `rtk-bash-shell` (Linux/macOS) line with `disabled: true`, and restore the
  platform's own `pwsh-sandbox` / `bash-sandbox` line with `disabled: false`

## Known limitations

These are properties of rtk's rewrite rules, not plugin defects. None of them affects
correctness — the original command always runs when there is no equivalent:

- **No rtk equivalent** for pwsh cmdlets and shell builtins (`Get-ChildItem`,
  `Get-Process`, `Write-Output`, `echo`, `env`, …). Exit 1, silent, no token savings.
- **No rewrite for `sudo …`** — rtk deliberately passes sudo'd commands through.
- **No rewrite of commands with a file redirect** (`git status > out.txt`) or a
  command substitution (`echo $(git status)`); rtk refuses constructs it cannot attest.
- **Some sub-invocations are narrower than the tool's own surface.** Examples measured
  on rtk 1.2.1 (identical to 1.1.0, and still identical on 1.3.0): `npm test` and `pnpm test` are not rewritten (the rules cover
  `npm run/exec/x` and `pnpm run/exec/i/install/list/ls/outdated`, not the bare `test`
  script alias); `dotnet build` is rewritten but `dotnet test` is not; `vitest run`
  comes back as `rtk vitest` (the `run` word is absorbed by rtk). All of these are rtk
  behaviour, and all simply mean "original command runs".
- **`rtk rewrite` does not suppress identity rewrites.** A command already in rtk form
  comes back unchanged under exit 0/3; suppression is the caller's job, which is why
  the plugin compares the result against the input.
- **Pipelines, groups and flags are taken exactly as rtk takes them.** Measured one by
  one on rtk 1.2.1 and re-run on 1.3.0 with identical results: `ls | wc -l` and `git log | wc -l` both **exit 1** (upstream
  `hooks/README.md` lists `wc` as pipeline-safe, which the measurement does not bear
  out); `git status |& git log` **exit 1** (`|&` unsupported); `{ git status; }` and
  `( git status )` **exit 1** (groups are not rewritten); `cat -v f.txt` **exit 1**
  while `cat -n f.txt` → `rtk read -n f.txt` (only `-n` is modelled). For contrast:
  `git status | head -5` → `rtk git status | head -5` (producer only), and
  `git status 2>&1` → `rtk git status 2>&1` (`2>&1` is not a write redirect).
  All rtk-side behaviour; every case just means "original command runs".

## Verification

```powershell
node test.js               # zero-dependency suite, 16 groups (check count grows as
                           # coverage is added; printed in the final tally line)
                           #   A  rewrite exit-code contract (injected fake rtk,
                           #      including exit 2 with a message)
                           #   B  rtk missing / warn-once
                           #   C  recursion guard (explicit expectation table:
                           #      command / contract product / spawn count)
                           #   C2 identity-guard parity (real rtk, incl. transparent
                           #      prefixes and RTK_REWRITE_HOST)
                           #   D  failure safety
                           #   D2 failure safety, supplementary
                           #   E0 export surface and module boundary
                           #   E1a leading-dash commands (fake rtk, plus the
                           #      every-call-carries-`--` guard)
                           #   E1b leading-dash commands (real rtk)
                           #   E  isRtkInvocation unit checks, supplementary set
                           #   F  compound commands & pipelines (real rtk)
                           #   G  command-family smoke (all 12 families, real rtk)
                           #   H  module contract (exports, package.json, patch file)
                           #   I  multi-platform bash executor (linux/darwin branches
                           #      via RTK_TEST_PLATFORM, real module-loading path)
                           #   J  stats module (history.db read, route contract, package.json/patch)
                           #   K  client readout module (composer dock seat registration, soft failure)
```

The suite injects a **fake rtk** through `RTK_BIN` — a small `rewrite` script whose exit
code, stdout and timing are driven by `FAKE_SCENARIO` — so every contract branch is
exercised without depending on which rtk is installed, and a call log proves that the
recursion guard really skips spawning rtk. Groups F and G do call the **real** rtk
(absolute path) and use its current output as the oracle rather than hard-coding
expected strings, which is why they stay valid as rtk evolves. The host dependency
(`@deepseek-ai/dsh-pwsh-sandbox`) is stubbed through `DSH_INSTALL_PACKAGE_JSON`, so the
suite runs without `node_modules`.

Two environment variables exist for mutation testing:
`RTK_TEST_TARGET` points the suite at a mutated copy of `index.js`, and
`RTK_TEST_SOFT=1` downgrades "contract divergence but not blocking" findings from FAIL
to WARN.

Runtime verification (three mutually confirming pieces of evidence):

1. **Harness log**: `[rtk-rewrite] "orig" -> "rewritten"` appears when shell commands
   run (in web mode it lands in the startup-redirected log file, e.g. `dsh-web.log`)
2. **rtk history.db** (`C:\Users\<user>\AppData\Local\rtk\history.db`): every
   successful rewrite is recorded as an `original_cmd → rtk_cmd` row
3. **`rtk gain`**: the Total commands count climbs as commands execute

> Note: pick probe commands rtk **definitely knows** (`git status`, `cat`, etc.).
> pwsh-specific commands (`Write-Output`, bare `Get-ChildItem`, …) make rtk exit 1
> with no equivalent — silent and unrecorded. **No record ≠ plugin not working**;
> this is the most common pitfall when troubleshooting.

To check coverage for a specific command before blaming the plugin, ask rtk directly —
this is exactly the call the plugin makes:

```powershell
rtk rewrite "git status"          # exit 3, prints: rtk git status
rtk rewrite "Get-ChildItem"       # exit 1, prints nothing
```

## Behavioural parity

The plugin's "is this already an rtk invocation" check (`isRtkInvocation`) has to agree
with rtk's own guard, and that agreement is not asserted by reading source — it is
checked case by case by a reproducible probe script.

**Three evidence channels** (rtk compiles its whole rule table into the binary, with no
resource section and no config file to edit, so all three are needed for cross-checking):

1. **Static PE inspection** (REA): target `rtk.exe`, rtk 1.2.1 (this channel was **not**
   re-run against the 1.3.0 binary — the digests below are the 1.2.1 artifact), PE32+ amd64,
   `sha256=54a980783fc18816b51f2100d714fbe1c7ce1c3f9d88d65f38dd17ac849a0c25`,
   18,560,000 bytes; no delay-imports and no PE resource directory
   (`directories: []`, `resources: []`) — rules, filters and permission rules are all
   compiled into `.rdata`.
2. **Targeted upstream source reading**: the `origin/develop` of a local clone of
   `rtk-ai/rtk` =
   `dev-1.2.0-rc.620-147-g24ff2267`; the `rewrite` contract files are unchanged since
   `bd7f87e`. The identity guard lives at `registry.rs:832` (single-command entry) and
   `:2004` (compound-segment entry).
3. **Process-level oracle**: the real exit code and stdout of
   `rtk.exe rewrite "<cmd>"`. The local binary *is* the oracle; no expected strings are
   hard-coded.

REA's layered backends are unavailable on this machine (Ghidra unconfigured, Hopper does
not support win32, IDA/Kuna unconfigured, and Windows process capture is unavailable), so
**every behavioural conclusion rests on channel 3**, with channels 1 and 2 explaining
*why*. That boundary is recorded in
`.planning/2026-11-20-rtk-parity/rtk-rewrite-behavior-spec.md`.

**How to run** (an `rtk` executable must be on `PATH` — the script uses
`execFileSync('rtk', …)`; for a non-PATH install, change the spawn target inside the
script):

```bash
node .planning/2026-11-20-rtk-parity/probe-parity.mjs
```

For each of the 47 cases the script does two things: calls the plugin's
`isRtkInvocation(cmd)`, then calls the real `rtk rewrite "<cmd>"`. A divergence is
defined as "the plugin skips (no spawn) but rtk would actually rewrite". The reverse —
"plugin does not skip but rtk rewrites nothing" — costs one extra spawn and is harmless,
so it is not counted.

**Current measured output** (re-run on rtk 1.3.0, this machine, 2026-11-30; first measured
on 1.2.1 after the v1.1.14 fix — the numbers are unchanged):

```
总用例: 47 | 分歧(漏改写): 0
--- 分歧明细（插件跳过但 rtk 会改写）---
```

**0 divergences out of 47.** Two edge-whitespace variants are fixed by the same change:
Rust's `char::is_whitespace` includes U+0085 NEL while JS `trim()` does not, and
`"rtk git status\u0085"` was measured as exit 3 + `"rtk git status"` (a genuine rewrite), so
the plugin tests the edges with `/^[\s\u0085]|[\s\u0085]$/` instead of a plain `trim()`
comparison.

Before the fix there was exactly one divergence: the
whitespace variant `"  rtk git status"` was treated as an rtk invocation and skipped, while
rtk trims it and echoes back a whitespace-stripped `rtk git status`. Per the contract
described under [rtk version compatibility](#rtk-version-compatibility), stdout ≠ input is a
genuine rewrite and **must be adopted** — "same semantics" is not a licence to skip it. The
fix makes `isRtkInvocation` short-circuit to false on `text !== text.trim()` before segment
splitting, handing the whitespace form to rtk to normalise.

A wider `lead-verify.mjs` sweep (113 cases: compound/pipeline/background/multi-line, all
four whitespace classes, the 8 rtk spellings, 9 transparent prefixes, 20 refused constructs)
reports **0** invariant violations as well, with 41 harmless extra spawns.

## File Layout

```
├── index.js          # RtkShellExecutor, platform-mapped
│                     # (isRtkInvocation + rtkRewrite + execute; win32 → pwsh base, else bash base)
├── lib/
│   ├── stats.js      # reads rtk history.db (node:sqlite, read-only, fail-open)
│   ├── http.js       # /rtk-stats/api route handler (passes the host connection fence)
│   └── stats-plugin.js # cordis plugin exposing the stats route ({inject, apply})
├── client/
│   └── client.js     # readout below the composer (__ModuleLoader__ single-file module)
├── cordis.patch.yml  # bundle patch: disable pwsh/bash-sandbox + insert rtk-pwsh-shell / rtk-bash-shell / rtk-stats
├── package.json      # dsh.bundle.patch + dsh.client; no runtime dependencies
├── test.js           # zero-dependency verification suite (16 groups)
├── README.md         # English (this file)
└── README_zh.md      # 中文
```

## License

[MIT](LICENSE) © 2026 mengqi1436
