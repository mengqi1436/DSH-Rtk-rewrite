# dsh-pwsh-rtk-rewrite

[English](./README.md) | **中文**

> **⚠️ 停止维护声明**
>
> 本仓库（`dsh-pwsh-rtk-rewrite`）已停止维护，不再接收功能更新、缺陷修复或上游兼容性适配。
> 已发布的 npm 版本仍可安装，但不再保证与后续 DeepSeek Harness（DSH）或 rtk 版本兼容。

DeepSeek Harness（DSH）原生 [rtk](https://github.com/rtk-ai/rtk) 桥接插件：把当前平台的
默认 shell 执行器替换为 rtk 改写子类，**所有 shell 命令在执行前经
`rtk rewrite "<cmd>"` 透明改写**——Windows 上是 pwsh，Linux/macOS 上是 bash——
让 rtk 的紧凑输出格式直接为每次工具调用节省 token。

已在本机实测验证（2026-09-25，dsh 0.1.7-rc.2 + rtk 0.50.0 + Node v24.19.0）：

```
[rtk-rewrite] "git status" -> "rtk git status"
[rtk-rewrite] "cat E:\\CLI\\dsh-web.log" -> "rtk read E:\\CLI\\dsh-web.log"
# 连复合命令也能逐段改写：
"cat a.log; git status; grep -c x b.log"
  -> "rtk read a.log; rtk git status; rtk grep -c x b.log"
```

`rtk gain` 统计随命令执行实时上升（实验：Total commands 10274 → 10277，
与 dsh-web.log 的 3 条改写日志一一对应）。

2026-11-08 在本机重新确认（Windows 11 10.0.26300 + rtk 1.1.0 + Node v26.13.0 +
DSH 桌面端 0.2.2-rc.1）：退出码契约未变，下文命令族表的全部条目即当日用
`rtk rewrite` 实测得出。

**v1.2.0 起支持多端**：Linux/macOS 上插件改为子类化 `SandboxBashExecutor`
（`@deepseek-ai/dsh-bash-sandbox`），与内核自身的 shell 选择逻辑对齐
（`dsh-settings`：`win32 ? pwsh-sandbox : bash-sandbox`），也与 base bundle 里两行
带平台互斥 guard 的执行器注册对齐。bash 侧行为由测试 I 组锁定（22 项：基类解析、
改写链路、递归防护、失败安全、spec 透传），对每个模拟平台走真实模块加载路径执行。

**不用白名单、不用逐命令配置、不用注册任何东西。** 插件把整条命令字符串交给
`rtk rewrite`，rtk 返回什么就用什么，所以覆盖范围**等于你装的 rtk 认识的范围**——
全部 12 个命令族（见[支持的命令族](#支持的命令族)）装好插件当天即可用，rtk 以后新增的
命令族也无需升级插件。

## 支持的命令族

rtk 按生态把过滤器放在 `src/cmds/` 下
（[上游目录结构](https://github.com/rtk-ai/rtk/tree/develop/src/cmds)）：11 个生态目录
加上与语言无关的 `system`，共 12 个族（目录列表与 `src/cmds/mod.rs` 一致：
`cloud dotnet git go js jvm php python ruby rust scala system`）。下表列出各族会被改写的
命令；每条都在本机跑过 `rtk rewrite` 并确认返回了非空改写结果。

| 族 | 会被改写的代表性命令 |
|----|----------------------|
| **cloud** | `aws …`、`docker ps`、`kubectl get`、`oc get`、`curl`、`wget`、`psql`、`gcloud`、`helm`、`terraform plan`、`tofu plan`、`pulumi preview`、`ansible-playbook`、`rsync`、`sops`、`iptables`、`systemctl status`、`ping`、`skopeo`、`ssh`、`brew install`、`composer install`、`liquibase` |
| **dotnet** | `dotnet build`、`dotnet restore` |
| **git** | `git status/log/diff/show/add/commit/checkout/push/pull/branch/fetch/stash/worktree/ls-tree`、`gh pr/issue/run/repo/api/release`、`glab mr/issue/ci/pipeline/api/release`、`gt …`、`jj …`（rtk 1.4.0 起 `jj log` 带 `-p`/`-s`/`--stat`/`--summary`/`--git`/`--patch` 时透传不改写）、独立 `diff` |
| **go** | `go test/build/vet`、`golangci-lint run` |
| **js** | `npm`/`pnpm`/`npx`/`bun`/`bunx`/`deno` 各类调用、`tsc`、`eslint`/`biome`/`lint`、`prettier`、`next build`、`ng build`、`jest`、`vitest`、`playwright`、`prisma` |
| **jvm** | `mvn`/`./mvnw`/`mvnd`、`./gradlew`/`gradle` |
| **php** | `php artisan …`、`php -l`、`phpunit`、`phpstan analyse`、`pest`、`paratest`、`ecs`、`pint`、`phpt` |
| **python** | `pytest`、`python -m pytest`、`ruff check/format`、`mypy`、`python -m mypy`、`pip list/outdated/install/show`、`uv run/sync/pip install`、`sqlfluff lint`、`poetry install/lock/update`、`basedpyright` |
| **ruby** | `bundle install/update`、`rake test`、`rails test`、`rspec`、`rubocop` |
| **rust** | `cargo build/test/clippy/check/fmt/install` |
| **scala** | `sbt test/testOnly/testQuick/compile/run/clean/assembly/package` |
| **system** | `cat`/`head`/`tail`（→ `rtk read`）、`grep`、`rg`、`ast-grep`、`ls`、`find`、`tree`、`wc`、`diff`、`ctest`、`du`、`df`、`ps`、`stat`、`jq`、`just`、`make`、`mix`、`pio run`、`quarto render`、`task`、`turbo`、`trunk build`、`nx`、`yamllint`、`shellcheck`、`markdownlint`、`hadolint`、`gcc`、`ty`、`nix search`（只匹配 `nix [flags] search`；`nix build`/`nix eval`/`nix shell` 仍 exit 1 不改写，rtk 1.3.0 新增） |

除 12 个源码族之外，rtk 还有 TOML 声明的过滤器（`src/filters/*.toml`，上游 62 个）。
它们走同一个 `rtk rewrite` 入口，同样不需要插件做任何改动。

没有 rtk 等价的命令返回 exit 1，原样执行。实际就是**pwsh cmdlet 与 shell 内建**：
`Get-ChildItem`、`Get-Process`、`Write-Output`、`echo`、`env`，以及 rtk 刻意不动的情形
（`sudo …`、带写重定向的 `git status > out.txt`、带 `--json` 的 `gh`、带 `-n` 以外旗标的
`cat`）。这是预期行为：没有等价意味着没有收益，不是出错。

### rtk 会穿透的透明前缀

rtk 会对包装命令**剥掉前缀、改写内部命令，再把前缀装回去**。这是 rtk 侧行为（上游常量
`ROUTABLE_WRAPPER_PREFIXES`、`SHELL_KEYWORD_PREFIXES`、`PROCESS_WRAPPERS`，剥壳深度上限
`MAX_PREFIX_DEPTH = 10`）；插件把整条命令交给 `rtk rewrite`，自己不做任何前缀处理。
rtk 1.2.1 实测，2026-11-30 在 rtk 1.3.0 上逐行复测——下表每一行结果完全相同：

| 输入 | 实测输出 |
|------|----------|
| `uv run pytest` | exit 3 → `uv run rtk pytest` |
| `timeout 30 git status` | exit 3 → `timeout 30 rtk git status` |
| `time git status` | exit 3 → `time rtk git status` |
| `nice git status` | exit 3 → `nice rtk git status` |
| `noglob git status` / `command git status` / `builtin git status` / `exec git status` / `nocorrect git status` | exit 3 → 各自保留前缀，内部命令加上 `rtk` |
| `direnv exec . git status` | **exit 1**（`direnv exec` 不在内置表，不改写） |

插件对这些命令**不会**误判成「已是 rtk 调用」而跳过：`isRtkInvocation` 对
`uv run rtk git status`、`timeout 30 rtk git status`、`time rtk git status`、
`nice rtk git status`、`noglob/command/builtin/exec/nocorrect rtk git status`
一律返回 false（逐条实测）。跳过也没有收益——rtk 剥掉前缀后发现内部已是 `rtk`，会落进
恒等守卫，实测这些形态全部 **exit 1**。

## 兼容性验证

**`@deepseek-ai/dsh-bash-sandbox`**（Linux/macOS 侧基类，v1.2.0 起）：bash 沙箱
执行器与 pwsh 版结构完全对称——`SandboxBashExecutor` 继承 `LocalBashExecutor`，
同样暴露 `execute(spec)` 覆写点与 `resolve()` 策略印章，且
`LocalBashExecutor.execute` 就是 `executeArgv(spec, ["bash", "-c", spec.command])`
（对照桌面 asar 内 0.2.2-rc.3 内核源码核实；`dsh-base/cordis.patch.yml` 用
`disabled: !!js` 平台 guard 注册两行执行器）。bash peer 范围为
`>=0.2.0-rc.1 <0.3.0-0`——0.2.2-rc.3 在 `includePrerelease` 下满足、默认 semver
语义下正确排除，与 pwsh peer 性质一致。

**0.2.0 兼容性**（2026-09-29 验证）：`@deepseek-ai/dsh-pwsh-sandbox@0.2.0-rc.1`
与 `0.1.7-rc.2` 的 `lib/index.js` **逐字节相同**（252 行 0 差异），`SandboxPwshExecutor`
具名导出、`execute(spec)` 签名与 resolve() 策略印章层全部不变——本插件**无需代码改动**，
peerDependencies 已扩展为 `>=0.2.0-rc.1 <0.3.0-0`（v1.1.0 起）。

**0.2.0-rc.2 兼容性**（2026-09-30 验证）：`@deepseek-ai/dsh-pwsh-sandbox@0.2.0-rc.2`
与 `0.2.0-rc.1` 的 `lib/index.js` **逐字节相同**（SHA256 一致 `BED19D2C…`，252 行 0 差异），
包内差异仅 `package.json` 的版本号与依赖版本号（rc.1 → rc.2）——rc.2 修复的「持久
PowerShell 在完成状态后带有空格时无法正确识别命令结束、丢失退出码或泄露内部标记」
问题位于 dsh 内核侧而非本 sandbox 包。另将桌面端 0.2.0-rc.2 `app.asar` 内置的
`dsh-pwsh-sandbox` 提取比对，与 npm rc.2 亦**逐字节一致**（同一 SHA256）。

**0.2.1 兼容性**（2026-10-17 验证）：`@deepseek-ai/dsh-pwsh-sandbox@0.2.1-rc.2`
与 `0.2.0-rc.2` 的 `lib/index.js` **逐字节相同**（SHA256 一致 `BED19D2C…`，0 差异）
——0.2.1 系列至今仅动 README/locale/package.json 元数据。桌面端 0.2.1-rc.1
`app.asar` 内置副本提取比对亦为同一 SHA256；内核中 `pwsh-sandbox` cordis 行仍在，
上游 changelog（v0.2.1-rc.1/rc.2）无 shell 执行器或 patch 机制相关破坏性变更。
本插件**无需代码改动**，既有 peer 范围 `>=0.2.0-rc.1 <0.3.0-0` 已覆盖
0.2.1-rc.1/rc.2；当时 `test.js` 以 devDependency 方式加载 `0.2.1-rc.2` 副本，
在裸 node 下持续验证子类化契约（该 pin 后续已随 0.2.1-rc.3 更新，见下条）。

**0.2.1-rc.3 兼容性**（2026-10-24 验证）：`@deepseek-ai/dsh-pwsh-sandbox@0.2.1-rc.3`
与 `0.2.1-rc.2` 的 `lib/index.js` **逐字节相同**（SHA256 一致 `BED19D2C…`，252 行
0 差异），包内差异仅 `package.json`——版本号及其内部依赖版本号（rc.2 → rc.3）。
上游 [dsh-v0.2.1-rc.3](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.1-rc.3)
changelog 无 shell 执行器或 patch 机制相关破坏性变更：对 `dsh-v0.2.1-rc.2` 做全量
tree 比对，`packages/shell/**`、`packages/sandbox/**`、`packages/subprocess/**` 仅各自
`package.json` 的版本号变化（无源码文件变更），patch 文法文件
`packages/bundle/base/cordis.patch.yml` 两 tag 完全一致（唯一变动的
`cordis.patch.yml` 是 web bundle 新增一条 UI 入口定制插件行）。本插件**无需代码改动**，
既有 peer 范围 `>=0.2.0-rc.1 <0.3.0-0` 在 DSH 的
`semver.satisfies(..., { includePrerelease: true })` 判定下已覆盖 0.2.1-rc.3。本条核查
当时 `test.js` 仍以 devDependency 方式加载 `0.2.1-rc.3` 副本；该套件此后改为通过
`DSH_INSTALL_PACKAGE_JSON` 注入假宿主包，不再依赖这个 pin 被安装。本条通过比对 npm 包与
上游仓库 tree 得出，未对桌面端做重新安装复验。

**0.2.2-rc.1 兼容性**（2026-11-08 验证，对照上游 `master` HEAD `fcc0ad4`）：本插件依赖的
四个契约面**均无破坏性变更**。`packages/shell/shell/src/types.ts` 里 `ShellExecRequest`、
`ShellExecSpec`（同样 10 个字段、同样可空性）、`ShellRunResult`、`ShellProcess`、
`ShellExecution`、`ShellSandboxInfo`、`ShellExpiryPolicy` 与 0.2.1-rc.5 逐字段一致；
`SandboxPwshExecutor` 仍继承 `PwshLocalExecutor`，`execute(spec)` 仍是可覆盖的
`override`（非 final），三分支（`danger-full-access` / confined / `confined === undefined`）
与结果句柄的原地 memoize 均保留；`packages/shell/pwsh-sandbox` 与
`packages/shell/pwsh-local` 的 `Config` 字段、`resolve` 逻辑、`argv()`（含编码 preamble）
与 `onProcessDone` 签名均未变。patch 文法未变——base bundle 里的 `- id: pwsh-sandbox` 行
仍在，id-target 照旧命中。插件**无需代码改动**；peer 范围 `>=0.2.0-rc.1 <0.3.0-0`
在 DSH 使用的 `satisfies(..., { includePrerelease: true })` 语义下同样覆盖 0.2.2-rc.1。
两点如实说明：本地上游仓库是 `--depth 1` 浅克隆且没有 per-package CHANGELOG，因此本条是
按 `master` 的源文件逐个比对，而非按 commit 区间比对。

**0.2.2-rc.5 兼容性**（2026-11-20 验证，npm 包逐字节比对）：桌面端内核已升到
`dsh 0.2.2-rc.5`，本插件依赖的两个沙箱包均**零代码差异**：
`@deepseek-ai/dsh-pwsh-sandbox@0.2.2-rc.5` 的 `lib/index.js` 与 `0.2.1-rc.3`
**逐字节相同**（SHA256 同为 `bed19d2c…`，252 行 0 差异）；
`@deepseek-ai/dsh-bash-sandbox@0.2.2-rc.5` 与 `0.2.2-rc.3` 同样**逐字节相同**
（SHA256 同为 `0f788f99…`）。`SandboxPwshExecutor` / `SandboxBashExecutor` 的具名导出、
`execute(spec)` 覆写点、`resolve()` 策略印章层全部保留。插件**无需代码改动**；
peer 范围 `>=0.2.0-rc.1 <0.3.0-0` 覆盖 0.2.2-rc.5。

`devDependencies` 同步对齐到 `0.2.2-rc.5`，并显式补上 `@deepseek-ai/cordis@4.1.0`。
后者是必需的：rc.5 把 peer 收紧到 `@deepseek-ai/cordis ~4.1.0`（本地原为 4.0.5），
而 npm 不会自动补 devDependency 的 peer，只改 sandbox 版本会直接 ERESOLVE。补上之后
`npm install` 干净通过，lock 里 `dsh-pwsh-sandbox` 及其内部依赖（`dsh-shell`、
`dsh-pwsh-local`、`dsh-sandbox`、`dsh-sandbox-policy`、`cordis`、`cosmokit` 等）
一并升到与桌面内核 0.2.2-rc.5 相同的版本线——即本地开发参照与运行时内核完全同版。
该项仍只服务本地类型/调试参照，不参与发布包运行时解析（套件用
`DSH_INSTALL_PACKAGE_JSON` 注入假宿主包，故 CI 无 `node_modules` 也能跑）。

**0.3.0-rc.3 兼容性**（2026-12-17 验证，npm 包逐字节/源码比对）：
`@deepseek-ai/dsh-pwsh-sandbox@0.3.0-rc.3` 与 `@deepseek-ai/dsh-bash-sandbox@0.3.0-rc.3`
的 `lib/index.js` 与 `0.2.2-rc.5` **逐字节相同**，包内差异只有 `package.json` 的版本号与
peer 依赖（cordis `~4.2.1`、内部包 `0.3.0-rc.3`）。被继承的 `dsh-pwsh-local` 仅新增
`program` getter 与注释调整，`execute`/`argv`/`resolve` 不变；`dsh-shell` 新增可选的
`program` getter（默认 `undefined`），`ShellExecSpec`/`ShellExecution` 字段不变。
`dsh-subprocess` 源码无差异；`dsh-subprocess-local` 仅改 PATH 可执行判定，`spawn`
签名与行为不变。`dsh-base/cordis.patch.yml` 仍保留 `pwsh-sandbox` / `bash-sandbox` 两行
与相同平台 guard，id-target 照旧命中。`dsh-tools` 的 `tools/pre-execute` 签名
`(exec, next)` 与 `ToolExecution.name/arguments/agent` 不变；`dsh-session-store` 仍以
`sessions` 服务提供 `get(id)`，`header.cwd/parentSession/origin/delegationDepth` 保留。
客户端 `conversation.composer.dock` 插槽、`ctx.slots.inject/register` 与
`ctx.locale.register(ns, locale, dict)` 签名不变。

宿主连接栅栏有一处迁移：0.3.0 的 `connection` 服务移除了 `requestRejection(req)`，
但 `webServer` 路由新增内建 `auth`（缺省 `required`，经 `webserver/authorize` 由连接
插件裁决，未认证时返回 401/403/503）。插件注册路由时未传 `auth`，因此在 0.3.0 下由
宿主默认拦截未认证请求；0.2.x 仍走插件内 `requestRejection` 分支。两条路径并存，
插件**无需代码改动**。peerDependencies 扩展为 `>=0.2.0-rc.1 <0.4.0-0`（pwsh 与 bash
相同），在 DSH 的 `satisfies(..., { includePrerelease: true })` 语义下覆盖 0.3.0-rc.3；
`devDependencies` 对齐 `0.3.0-rc.3` 与 `@deepseek-ai/cordis@4.2.1`。

**桌面端适配**（2026-09-30 实机验证并修复，v1.1.3）：桌面端 0.2.0-rc.2 的 dsh 内核
打包在 `resources\app.asar` 内，桌面 profile 依赖链与 node 目录布局均解析不到内核包，
插件原四条探测链全部落空 → `rtk-pwsh-shell` 服务加载失败、patch 静默回退原生 shell
（装配层 patch 声明正确，`loadProfileDirectory` 实探确认）。v1.1.3 新增第五条
**Electron 桌面布局探测链** `<exe 目录>\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh`，
在桌面端主进程形态下实测命中（Electron 的 asar fs 支持）；当时 `node test.js` 在该形态下
6 项全过（该套件此后重建为[验证](#验证)一节所列的 8 组，桌面端 asar 候选路径现由 H 组做
结构断言）。装 v1.1.3 后**重启桌面端**即生效，无需设置 `DSH_INSTALL_PACKAGE_JSON`。

## 环境要求

- **DeepSeek Harness ≥ 0.1.7（含 0.2.0-rc.1 / 0.2.0-rc.2 / 0.2.1-rc.1 /
  0.2.1-rc.2 / 0.2.1-rc.3 / 0.2.2-rc.1 / 0.2.2-rc.5 / 0.3.0-rc.3）桌面端**
  （`dsh` CLI，插件机制 `dsh plugin`）
- **`rtk rewrite` 子命令可用**且在 PATH 上（上游参考 hook 标注 `Requires: rtk >= 0.23.0`；
  可用 `RTK_BIN` 环境变量指定别名或非 PATH 安装）。契约已对照 rtk 0.50.0 实测、
  2026-10-03 对照 0.51.0 复核、2026-11-08 对照 1.1.0 复核、2026-11-20 对照 1.2.1 复核、
  2026-11-30 对照 1.3.0 复核、2026-12-17 对照 1.4.0 复核：退出码语义全程未变。
- Windows + PowerShell **或** Linux/macOS + bash：win32 上插件替换 pwsh 执行器
  （`SandboxPwshExecutor`）；linux/darwin 上替换 bash 执行器（`SandboxBashExecutor`）
  ——与内核 base bundle 注册的两行执行器及其平台互斥 guard 完全对应。其他 shell
  工具不受影响。

## rtk 版本兼容性

插件不钉一个很窄的 rtk 版本区间，因为它只消费 `rtk rewrite` 的**进程契约**
（退出码 + stdout），从不链接 rtk 内部。该契约在已探测的每个版本上都稳定：

| rtk 版本 | 探测时间 | 结果 |
|----------|----------|------|
| 0.50.0 | 2026-09-25 | 支持的命令 exit 3 + stdout，其余 exit 1 无输出 |
| 0.51.0 | 2026-10-03 | 不变 |
| 1.1.0（本机） | 2026-11-08 | 不变；上文命令族表的全部实测即基于此版本 |
| 1.2.1（本机，当时） | 2026-11-20 | 不变；exit 3/1 语义、恒等透传、复合与管道改写、`RTK_DISABLED=` 前缀全部复现；v1.2.0→v1.2.1 的改动集中在 cargo 前缀路由、proxy 与 hook 完整性，未触及 `rewrite` 契约 |
| 1.3.0（本机，当时） | 2026-11-30 | 不变。四值退出码语义各自未变（Allow 0 / Deny 2 / Ask 3 / Default 3 / Defer 1）；递归守卫文本与 1.2.1 逐字节相同（`src/discover/registry.rs:1050` 与 `:2224`）；`rtk gain -f json` 的 `summary` 仍是同一组 8 字段。唯一新增路由是 `rtk nix`（只匹配 `nix [flags] search`）。上面前缀表与恒等守卫表逐行复测结果完全相同 |
| 1.4.0（本机，当前） | 2026-12-17 | 不变。四值退出码语义、恒等透传、复合与管道改写、`RTK_REWRITE_HOST=openclaw` 行为均与 1.3.0 相同；`rtk gain -f json` 的 `summary` 仍是同一组 8 字段；`jj log -r 'all()'` 与 `nix search` 照旧改写。行为变化只在过滤侧：`jj log` 带 `-p`/`-s`/`--stat`/`--summary`/`--git`/`--patch` 时改由 `exclude_command` 透传（exit 1，不改写；1.3.0 下会改写），log 无 severity 行的计数、grep 旗标回退与 vitest 5 报告解析属 rtk 输出内容，不影响 `rewrite` 进程契约 |

**恒等守卫是字面量且大小写敏感的——这是 rtk 侧的一条硬上限。** rtk 只在首词字面等于
`rtk ` 时才认为「已是 rtk 调用」（大小写敏感、不认路径、不认 `.exe`）。所以下面这些形态
rtk 都当作**普通命令**处理，实测全部 **exit 1**（不改写）：

| 输入 | rtk 1.2.1 实测，1.3.0 与 1.4.0 完全相同 |
|------|-------------------------------|
| `RTK git status` | exit 1 |
| `./rtk git status` | exit 1 |
| `rtk.exe git status` | exit 1 |
| `<rtk 绝对路径> git status`（如 `C:/.../rtk.exe git status`） | exit 1 |
| `  rtk git status`（前导两空格） | exit 3 → `rtk git status`（trim 后命中守卫） |

排查「为什么我的命令没被改写」时这条最常被忽略：**把 rtk 写成别的大小写或带路径，rtk 就
不再认它是 rtk 调用**。插件侧的判定比上游宽（大小写、路径、`.exe`、`ENV=x` 前缀都算
rtk 调用），方向是「插件跳过 → rtk 本来就 exit 1」，结论一致、无漏改写；这一点由下方
「行为对拍（parity）」一节逐条核对。

**`RTK_REWRITE_HOST` 只把 3 抬成 0，不改变改写内容。** 以 `git status` 为探针实测：

| 取值 | 退出码 |
|------|--------|
| 未设 / `claude` / `codex` / `pi` / `hermes` / `omp` / `opencode` | 3 |
| `openclaw` | 0 |

`openclaw` 下 `Get-ChildItem` 仍 exit 1（无等价，不变），`rtk git status` 变 exit 0
但仍原样回吐 `rtk git status`（插件靠结果与输入的字符串比较抑制）。所以同时认 0 与 3
是必需的，当前实现已满足。

**exit 2 带消息这条只有上游源码与 help 文案支撑，本机未能构造。** 本机既无
`~/.claude/settings*.json` 也无 `~/.rtk/config.toml`，构造不出 pipeline 规则拒绝，所以
「exit 2 + 一条消息」的实际输出没有实测样本。插件对它一律丢弃 stdout、原命令照跑、不告警
——这是保守方向：上游 help 明说该消息是拒绝/路由提示而**不是命令行**，采纳它会把一条提示
当成命令执行。

插件本身与平台无关：它只消费 `rtk rewrite` 的**进程契约**（退出码 + stdout），同一
rtk 版本的 Windows/Linux/macOS 构建契约一致。Linux 特有的问题（非登录 SSH shell 的
PATH、老 CPU 需源码编译）属于 rtk 侧，见[安装 / 卸载](#安装--卸载)。

**上游 `develop` 跑到发布线前面，这不构成兼容性问题。** 2026-11-20 复核时上游
`develop` 在 `dev-1.2.0-rc.620` 之后又走了 147 个提交（`git describe` →
`dev-1.2.0-rc.620-147-g24ff2267`），最新构建 tag 已是 `dev-1.3.0-rc.648`；而它自己的
`Cargo.toml` 仍写 `0.49.0`、`CHANGELOG.md` 也止于 `0.49.0`——这是三套不同的编号轨
（`dev-*` 构建 tag、release-please 发布版本、以及本机 `1.2.1` 这类安装包版本）。
它们**不是可比的 semver**，所以「本机 1.2.1 落后于 1.3.0-rc」是错误读法。真正要看的是
逐命令实测的能力：本机 1.2.1 已实现完整契约（exit 3 语义、恒等透传、复合/管道改写、
`RTK_DISABLED=` 前缀处理）。这 147 个提交里 `src/hooks/rewrite_cmd.rs`、
`decision.rs`、`permissions.rs` **零改动**，`src/lib.rs` 的 `Rewrite` 子命令定义与
退出码映射逐行不变，实际变更集中在 `src/discover/registry.rs`（cargo 前缀路由、
排除项按路径匹配）与文档——即改写覆盖面，而非插件消费的进程契约。

**命令覆盖随 rtk 增长，不随本插件增长。** 所有改写规则都在 rtk 二进制里（原生规则在
`src/discover/rules.rs`，另有 `src/filters/` 下 62 个 TOML 过滤器）。因此升级 rtk 就会
**自动扩大覆盖范围，无需升级插件**：插件只转发 rtk 的返回值，自己不含任何规则表。
反过来说，单独升级插件不会扩大覆盖范围。

## 工作原理

DSH 的插件体系（cordis）允许一个 bundle 通过 patch 声明替换服务行。
每个 context 只允许一个 `ctx.shell` 实现，因此 patch 做两件事：

1. **禁用平台自身的执行器行**：`- id: pwsh-sandbox / disabled: true` 与
   `- id: bash-sandbox / disabled: true`——两行在内核 base bundle
   （`dsh-base/cordis.patch.yml`）里本就带平台 guard，禁用非本平台那行是幂等空操作
2. **每平台插入一行本插件**：`insert:` 里 `id: rtk-pwsh-shell`
   （`disabled: !!js process.platform !== 'win32'`）与 `id: rtk-bash-shell`
   （`disabled: !!js process.platform === 'win32'`）——同一个包 default 导出，
   按平台解析到对应基类

加载后 shell 能力由 `RtkShellExecutor` 提供：win32 上继承 `SandboxPwshExecutor`，
linux/darwin 上继承 `SandboxBashExecutor`。执行流程：

```
execute(spec)
  ├─ RTK_DISABLED=1 ? ────────────────► 原样执行
  ├─ 命令已是 rtk 调用形态 ? ──────────► 原样执行（递归守卫）
  ├─ rtk rewrite "<cmd>"（5s 超时）
  │    ├─ exit 0 + stdout ──► 用改写后命令 super.execute({...spec, command})
  │    ├─ exit 3 + stdout ──► 用改写后命令 super.execute({...spec, command})
  │    ├─ exit 1            ──► rtk 无等价（pwsh cmdlet 等），静默原样执行
  │    ├─ exit 2            ──► rtk deny 规则命中，原样执行
  │    ├─ ENOENT            ──► rtk 不在 PATH，警告一次后原样执行
  │    └─ 超时/其他失败      ──► 原样执行
  └─ super.execute(spec)  （SandboxPwshExecutor / SandboxBashExecutor：
                           沙箱 confine 包住改写后命令）
```

### 失败安全语义

除「rtk 给出一条改写后的命令」以外的所有情形，最终都执行原命令。插件绝不阻断、
绝不拒绝、绝不降级沙箱：

| 情形 | 插件行为 |
|------|----------|
| rtk 未安装 / 不在 PATH（ENOENT） | 每个进程**只警告一次**，随后执行原命令 |
| rtk 无等价（exit 1） | 静默透传——pwsh cmdlet（`Get-ChildItem`、`Write-Output`）与 rtk 未建模的 bash 内建/别名（`echo`、`env`、`pwd`）的常态 |
| rtk deny 规则命中（exit 2） | 透传；权限决策属于宿主，不属于本插件 |
| rtk 超过 5s 预算 | 警告、杀掉子进程、执行原命令 |
| rtk 出现上游未定义的退出码或崩溃 | 丢弃 stdout，执行原命令——无法识别的码一律不当成改写 |
| 改写结果与输入逐字节相同 | 视为「无变化」，执行原命令（这是最后一道保险） |
| 环境里有 `RTK_DISABLED=1` | 完全不改写，执行原命令 |

上述任何一行都**不影响**沙箱语义：插件只覆写 `execute(spec)`，`resolve()`（沙箱 policy
印章）不动，兜底路径用未改动的 `spec` 调 `super.execute(spec)`。

只有 rtk 真正定义的四个码可能产出改写：0 与 3 把命令打在 stdout 上并被采纳，1 与 2 静默
透传，其余一律记一条警告后执行原命令。

### 关键设计决策

- **平台映射与内核对齐**：`resolveCorePackage()` 在 win32 返回
  `@deepseek-ai/dsh-pwsh-sandbox`/`SandboxPwshExecutor`，其余平台返回
  `@deepseek-ai/dsh-bash-sandbox`/`SandboxBashExecutor`——与 `dsh-settings` 的默认
  选择、与 base bundle 两行带平台互斥 guard 的执行器注册完全对应。两类包在每种
  内核安装（桌面 asar 与 CLI）里都有，一条解析链服务两个平台；平台在模块加载时
  读取一次（`RTK_TEST_PLATFORM` 仅验证套件使用）。
- **失败安全**：任何改写失败（rtk 缺失、无等价、超时、异常）都跑原命令，
  绝不阻塞或拒绝执行。插件只做「锦上添花」，永远不影响可用性。
- **沙箱语义完整保留**：只覆写 `execute(spec)`，`resolve()`（沙箱 policy stamp）
  不动；用展开 `{ ...spec, command: rewritten }` 传递，workdir/timeoutMs/signal/
  stdin/env 与沙箱字段全部原样。沙箱 confine 包裹的是**改写后**的命令。
- **spec.command 是原始命令**：UTF-8 preamble 在 `PwshLocalExecutor` 的 spawnSpec
  层才拼接；`LocalBashExecutor` 完全没有 preamble——它的 `execute(spec)` 就是
  `executeArgv(spec, ["bash", "-c", spec.command])`——两个平台的 `execute()` 看到的
  命令文本都可安全直接喂给 `rtk rewrite`。
- **内置包从 dsh 本体安装路径解析**：npm 上的
  `@deepseek-ai/dsh-pwsh-sandbox` 版本常落后或超前于本机 dsh 运行时
  （registry 曾长期停在 0.1.5-rc.3，0.2.0 起恢复发布但与桌面版装配仍可能错位），
  故该核心包声明为 peerDependency（供市场做 host-aware
  兼容发现），运行时按顺序自动探测：`DSH_INSTALL_PACKAGE_JSON` 环境变量 →
  正常依赖链 → Windows 布局 `<node目录>/node_modules/@deepseek-ai/dsh` →
  POSIX nvm 布局 `<node目录>/../lib/node_modules/@deepseek-ai/dsh` →
  Electron 桌面布局 `<exe目录>/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh`
  （v1.1.3 起，桌面端主进程内 fs 对 asar 透明，实测命中）。
- **rtk exit code 语义**（实测 rtk 0.50.0，2026-10-03 对照 0.51.0、2026-11-08 对照 1.1.0
  复核）：四个码分别是 **0 = 有改写输出且 allow 规则覆盖全链**、
  **1 = 无输出，未改写**、**2 = deny 规则命中，无输出**、
  **3 = 有改写输出，ask 规则命中或 allow 规则未覆盖全链**（含完全没有规则的情形）。
  `--help` 的文案曾被误读成「只要有改写就 exit 0」，那是条件句。**在没有 Claude 权限规则
  的机器上——DSH 桌面端安装即属此列——一切可改命令都是 exit 3 + stdout**，所以只认
  exit 0 的实现等于什么都没改写。0 和 3 都表示「这是改写结果」，1 和 2 都表示「保持原样」。
  已是 rtk 形态的命令在 0/3 下原样返回，这正是插件还要把结果与输入做比较的原因。
  Node 的 `execFile` 把子进程退出码放在 `err.code`（数字），spawn 失败（ENOENT）
  放字符串，所以判定统一用 `Number(err.code)`——Node 24 与 26 行为一致。
- **递归守卫**：插件不对「已经是 rtk 调用」的命令再做改写，这样 `rtk rewrite` 的输出可以
  安全交回，而不会让 rtk 改写自己。rtk 自己判断「已改写」的标记只是裸 `rtk ` 首词——
  大小写敏感、不认路径形式、不认 `.exe` 形式——所以守卫必须覆盖命令可能到达的更多形态
  （`rtk`、`rtk.exe`、`RTK.EXE`、二进制绝对路径、带引号的首词、`ENV=x` 前缀，以及复合
  命令后续段里的相同形态）。无论按哪种形态识别，上面那条「逐字节相等」的比较都保留为
  最后一道保险。
- **`RTK_DISABLED=1` 仅在插件 JS 层生效**（index.js 改写前自查，这也是它被写在
  [禁用](#禁用) 一节里、定位为「本插件自己的开关」的原因）。rtk 自己对 `RTK_DISABLED`
  的处理不同：它只在变量作为**命令文本里的 env 前缀**时生效
  （`RTK_DISABLED=1 git status` → exit 1 + stderr 一行警告）。把 `RTK_DISABLED=1` 作为
  **进程环境变量**设置并不能禁用 `rtk rewrite`——实测
  `RTK_DISABLED=1 rtk rewrite "git status"` 仍输出 `rtk git status` 且 exit 3。

## 安装 / 卸载

**前置**：DSH 桌面端 **0.2.0-rc.2+** 已捆绑 `dsh` 命令——在桌面端菜单栏点击
**"Manage dsh command"（管理 dsh 命令）** 完成安装即可，无需另装 Node/pnpm。

**安装**（必须钉精确版本：`@latest` 会被 release-age 校验回落到旧版）：

```powershell
dsh plugin --profile desktop add dsh-pwsh-rtk-rewrite@1.1.7 --registry=https://registry.npmjs.org/
```

> 版本号由 CI 维护：每次推送 `main` 都会自动 patch 升版并发布，所以上面的数字
> 可能落后于最新发布。若安装报 404，先执行 `npm view dsh-pwsh-rtk-rewrite version`
> 查到最新版本，再用该精确版本号替换。

**卸载**：

```powershell
dsh plugin --profile desktop remove dsh-pwsh-rtk-rewrite
```

也可以在 DSH 内置插件市场（[dshmarket](https://github.com/dsh-market/dsh-market)）中
一键安装。安装后重启桌面端 / 新会话生效（替换已安装代码需重启以加载新模块）。

**内核包解析说明**：桌面端 dsh 内核打包在安装目录的 `app.asar` 内（Windows 下
如 `E:\Tool\DSH\resources\app.asar\dsh\`），桌面 profile 的依赖链与 node 目录布局
均探测不到内核包。**v1.1.3 起插件新增 Electron 桌面布局探测链，在桌面端进程内
自动命中 `app.asar` 内核包，无需任何配置**。旧版本（≤ 1.1.1）在桌面端会因解析
失败而静默回退原生 shell（表现为装了插件但 rtk 不生效），手动兜底方式是在
**桌面端进程环境**里设 `DSH_INSTALL_PACKAGE_JSON` 指向
`<桌面端安装目录>\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh\package.json`；
升级到 v1.1.3 即无需此变量。

**Linux / macOS（DSH CLI profile，如无头服务器）**：安装与钉版本方式相同
（`dsh plugin --profile <名字> add dsh-pwsh-rtk-rewrite@<精确版本>
--registry=https://registry.npmjs.org/`），重启 harness 即可，bash 侧
（`rtk-bash-shell` 行）自动接管。两条 Linux 特有注意点：SSH `exec` 通道是非登录
shell、可能不加载 `~/.profile`，此时在 harness 启动环境里显式设
`RTK_BIN=/home/<你>/.local/bin/rtk`；rtk 官方 Linux 构建以较新的 x86-64 基线
（AVX2）编译，老 CPU 需按上游 INSTALL.md 源码编译（已在 Pentium G2020 / Ivy Bridge
机器上以 rtk 1.2.0 验证可行）。

**验证**：重启桌面端后跑一条 rtk 必认识的命令（如 `git status`），对比
`rtk gain` 的 Total commands 计数上升即生效；或在工具输出中看到 rtk 紧凑格式。

**生效**：桌面端同样是 Windows + pwsh 环境，插件照常生效；安装完成后**重启桌面端**
生效。

## 统计读数（对话框下方）

插件在输入框卡片正下方显示一行 rtk 节省读数，例如：

```
rtk  18 次命令 · 省下 2.1K tokens (23.8%)
```

**它读的不是 `rtk gain` 的文本**，而是 rtk 自己的历史库 `<rtk data dir>/history.db`
（Windows `%LOCALAPPDATA%\rtk\history.db`，其他平台 `$XDG_DATA_HOME/rtk/history.db`
或 `~/.local/share/rtk/history.db`）。`rtk gain` 只是这张表的只读投影：一次只给汇总、
不按项目切分，裸 `-f json` 也只有 `summary` 一块（8 个字段，rtk 1.3.0 未变；
`-f json --history` 会额外输出 `output_accounting`、`commands[]` 与 `recall_events[]`，
后两者各限 100 行——插件刻意直读表，不受这个截断影响）；表本身带 `project_path` 与逐条
`saved_tokens`，所以「本项目/本会话省了多少、跑了多少次命令」一条 SQL 就能算出来。

- **数字口径**：`saved` 是 rtk 记录的节省量；百分比的分母是「原本会进上下文的量」
  = 实际输出 + 节省量。有本项目记录时显示本项目，否则回退到全局。
- **插入点**：官方 `conversation.composer.dock` 席位
  （`@deepseek-ai/dsh-client-ui-conversation` 的 `slots.ts` 声明 `kind: 'list'`、
  `scope: 'session'`，渲染点在 `InputBar.tsx` 里宿主自己渲染上下文占用环的那一格）。
  `order: 5` 让它排在宿主自带统计（`order: 0`）之后。
- **数据通道**：同源路由 `/rtk-stats/api/summary?sessionId=…`，读 `history.db` 用只读
  连接，并且必须先过宿主的连接栅栏：0.2.x 上插件显式调用
  `ctx.connection.requestRejection(req)`（0.2.0-rc.1 起插件前缀路由不经宿主鉴权）；
  0.3.0 移除了 `requestRejection`，改由 `webServer` 路由内建 `auth`（缺省 `required`，
  经 `webserver/authorize` 由连接插件裁决）在宿主侧默认拦截未认证请求，插件注册时
  未传 `auth`，因此两代宿主都受栅栏保护。
- **失败都是软失败**：库不存在、`node:sqlite` 缺失（Node < 22.5）、宿主没有该席位、
  路由没挂上——读数直接不渲染，命令改写与执行完全不受影响。
- **不显示的情况**：本项目与全局都还没有记录时整行不渲染，避免一条空行把宿主的会话
  统计往下顶。
- **停掉读数**：profile patch 中 override `rtk-stats` 行 `disabled: true` 即可，
  只影响读数，不影响命令改写。

## 禁用

- **单命令**：环境变量 `RTK_DISABLED=1`——这是插件自己的 JS 层开关，改写前判定。
  注意上文提到的语义差异：rtk 自己只认**命令文本里**的 `RTK_DISABLED=` 前缀，
  不认进程环境变量。
- **自定义 rtk 二进制**：`RTK_BIN=/path/to/rtk`（或 `RTK_BIN=rtk.exe`）让插件指向一个
  不在 PATH 上的 rtk——不同版本、nightly 构建或包装脚本都行。插件就 spawn 这个路径，
  其它配置无需改动。
- **整行停用**：profile patch 中 override `rtk-pwsh-shell`（Windows）或
  `rtk-bash-shell`（Linux/macOS）行 `disabled: true`，并恢复平台自身的
  `pwsh-sandbox` / `bash-sandbox` 行 `disabled: false`

## 已知局限

以下都是 rtk 改写规则的性质，不是插件缺陷。它们都不影响正确性——没有等价时原命令照跑：

- **pwsh cmdlet 与 shell 内建没有 rtk 等价**（`Get-ChildItem`、`Get-Process`、
  `Write-Output`、`echo`、`env` 等）。exit 1、静默、无 token 收益。
- **`sudo …` 不改写**——rtk 刻意透传 sudo 命令。
- **带文件重定向的命令不改写**（`git status > out.txt`），**命令替换也不改写**
  （`echo $(git status)`）；rtk 拒绝它无法确认的构造。
- **部分子调用的覆盖比工具本身的能力窄。** rtk 1.2.1 实测例子（与 1.1.0 完全一致，1.3.0 下仍完全一致）：`npm test` 与
  `pnpm test` 不改写（规则覆盖的是 `npm run/exec/x` 与
  `pnpm run/exec/i/install/list/ls/outdated`，不含裸 `test` 脚本别名）；
  `dotnet build` 会改但 `dotnet test` 不会；`vitest run` 返回 `rtk vitest`
  （`run` 被 rtk 吞掉）。这些都是 rtk 侧行为，结果都只是「执行原命令」。
- **`rtk rewrite` 不做恒等抑制。** 已是 rtk 形态的命令在 exit 0/3 下原样返回，抑制是
  调用方的责任——所以插件要把结果与输入比较。
- **管道、分组与部分旗标按 rtk 自己的口径取舍。** rtk 1.2.1 逐条实测，1.3.0 复测结果逐条相同：
  `ls | wc -l` 与 `git log | wc -l` 都 **exit 1**（上游 `hooks/README.md` 把 `wc` 列为
  pipeline-safe，与实测不一致）；`git status |& git log` **exit 1**（不支持 `|&`）；
  `{ git status; }` 与 `( git status )` **exit 1**（分组不改写）；`cat -v f.txt` **exit 1**
  但 `cat -n f.txt` → `rtk read -n f.txt`（只有 `-n` 一个旗标被建模）。对照：
  `git status | head -5` → `rtk git status | head -5`（只改 producer），
  `git status 2>&1` → `rtk git status 2>&1`（`2>&1` 不算写重定向）。
  以上都是 rtk 侧行为，结果只是「执行原命令」。

## 验证

```powershell
node test.js               # 零依赖套件，16 组（项数随覆盖增加，以末尾统计行为准）
                           #   A  rewrite 退出码契约（注入假 rtk，含 exit 2 带消息）
                           #   B  rtk 缺失 / 只告警一次
                           #   C  递归防护（显式期望表：命令 / 契约产物 / spawn 次数）
                           #   C2 恒等守卫对拍（真 rtk，含透明前缀与 RTK_REWRITE_HOST）
                           #   D  失败安全
                           #   D2 失败安全补充
                           #   E0 导出面与模块边界
                           #   E1a 以 - 开头的命令（假 rtk，含「每次调用都带 --」全量守护）
                           #   E1b 以 - 开头的命令（真 rtk）
                           #   E  isRtkInvocation 纯函数单测（补充集）
                           #   F  复合命令与管道（真 rtk）
                           #   G  命令族冒烟（12 个族全覆盖，真 rtk）
                           #   H  模块契约（导出、package.json、patch 文件）
                           #   I  多端 bash 执行器（经 RTK_TEST_PLATFORM 跑 linux/darwin
                           #      分支，走真实模块加载路径）
                           #   J  统计模块（history.db 读取、路由契约、package.json/patch 声明）
                           #   K  客户端读数模块（composer dock 席位注册与软失败）
```

套件通过 `RTK_BIN` 注入一个**假 rtk**——一个 `rewrite` 脚本，退出码、stdout 与时序由
`FAKE_SCENARIO` 控制——因此每条契约分支都不依赖本机装的是哪个 rtk；另有调用日志可断言
「递归防护确实没有去 spawn rtk」。F、G 两组调**真** rtk（绝对路径），把它的当前输出
当 oracle，而非硬编码期望字符串，所以 rtk 演进时它们依然有效。宿主依赖
（`@deepseek-ai/dsh-pwsh-sandbox`）通过 `DSH_INSTALL_PACKAGE_JSON` 用假包顶替，
因此没有 `node_modules` 也能跑。

变异测试有两个环境变量：`RTK_TEST_TARGET` 把套件指向 `index.js` 的变异副本，
`RTK_TEST_SOFT=1` 把「与上游契约不符但非阻断」的发现从 FAIL 降级为 WARN。

运行时验证（三重证据互相印证）：

1. **harness 日志**：shell 命令执行时出现 `[rtk-rewrite] "orig" -> "rewritten"`
   （web 模式下落在启动重定向的日志文件，如 `dsh-web.log`）
2. **rtk history.db**（`C:\Users\<user>\AppData\Local\rtk\history.db`）：每次成功
   改写入库一条 `original_cmd → rtk_cmd` 记录
3. **`rtk gain`**：Total commands 计数随命令执行上升

> 注意：探针要选 rtk **必定认识**的命令（`git status`、`cat` 等）。
> pwsh 特有命令（`Write-Output`、裸 `Get-ChildItem` 等）rtk 报 exit 1 无等价，
> 静默且不入库——**无记录 ≠ 插件未工作**，这是排查时最容易踩的坑。

要单独确认某条命令的覆盖情况（在怀疑插件之前），直接问 rtk——这正是插件发出的调用：

```powershell
rtk rewrite "git status"          # exit 3，输出：rtk git status
rtk rewrite "Get-ChildItem"       # exit 1，无输出
```

## 行为对拍（parity）

插件对「是否已是 rtk 调用」的判定（`isRtkInvocation`）必须与 rtk 自己的守卫一致；这
一致性不靠读源码断言，而靠一个可复现的对拍脚本逐条核对。

**三路取证**（rtk 把规则表整张编译进二进制，没有资源段或配置文件可改，所以三路必须互相
印证）：

1. **静态 PE 取证**（REA）：目标 `rtk.exe`，rtk 1.2.1（这一路**未**对 1.3.0 的二进制
   重跑，下面的摘要仍是 1.2.1 的产物），PE32+ amd64，
   `sha256=54a980783fc18816b51f2100d714fbe1c7ce1c3f9d88d65f38dd17ac849a0c25`，
   18,560,000 字节；无 delay-import、无 PE 资源目录（`directories: []`、`resources: []`）
   ——规则表、过滤器、权限规则全部编译进 `.rdata`。
2. **上游源码定点**：本地 `` `<repo>/../_upstream/rtk` `` 克隆的 `origin/develop` =
   `dev-1.2.0-rc.620-147-g24ff2267`；`rewrite` 契约文件自 `bd7f87e` 起零改动。恒等守卫在
   `registry.rs:832`（单行入口）与 `:2004`（复合段入口）。
3. **进程级 oracle**：直接取 `rtk.exe rewrite "<cmd>"` 的真实退出码与 stdout，本机二进制
   即 oracle，不依赖任何硬编码期望值。

本机 REA 的分层后端不可用（Ghidra 未配置、Hopper 不支持 win32、IDA/Kuna 未配置，Windows
进程捕获亦不可用），所以**行为面结论一律以第 3 路实机 oracle 为准**，第 1、2 路用于解释
「为什么」。这条界限写在 `.planning/2026-11-20-rtk-parity/rtk-rewrite-behavior-spec.md` 里。

**跑法**（需要 `rtk` 可执行文件在 `PATH` 上——脚本内用 `execFileSync('rtk', …)`；非 PATH
安装时改脚本内 spawn 目标）：

```bash
node .planning/2026-11-20-rtk-parity/probe-parity.mjs
```

脚本对 47 条用例逐条做两件事：调插件的 `isRtkInvocation(cmd)`，再调真实
`rtk rewrite "<cmd>"`；分歧判据是「插件跳过（不 spawn）但 rtk 其实会改写」。反向的
「插件不跳过但 rtk 无改写」只多一次 spawn、无害，不计为分歧。

**当前实测输出**（2026-11-30 在 rtk 1.3.0 上复跑；最初于 rtk 1.2.1 的 v1.1.14 修复后测得，
数字未变）：

```
总用例: 47 | 分歧(漏改写): 0
--- 分歧明细（插件跳过但 rtk 会改写）---
```

**分歧计数 47 条里 0 条。** 另有两条边缘空白变体同样被修复：Rust 的
`char::is_whitespace` 包含 U+0085 NEL 而 JS 的 `trim()` 不包含，实测
`"rtk git status\u0085"` → exit 3 + `"rtk git status"`（真实改写），所以插件按
`/^[\s\u0085]|[\s\u0085]$/` 判边缘空白，而不是直接用 `trim()` 比较。

修复前是 1 条：`"  rtk git status"`（空白变体）被插件判为
rtk 调用而不 spawn，而 rtk 会 trim 后回吐一份去掉空白前缀的 `rtk git status`。按
[rtk 版本兼容性](#rtk-版本兼容性) 里说明的契约，stdout ≠ 输入就是一次真实改写，**必须采纳**
——不能以「语义相同」放过。修法是 `isRtkInvocation` 在分段判定之前先做
`text !== text.trim()` 短路返回 false，把空白形态交给 rtk 自己归一化。

另有 `lead-verify.mjs` 一份 113 条用例的加宽对拍（覆盖复合/管道/后台/多行/空白 4 类/
纯 rtk 的 8 种写法/透明前缀 9 种/拒绝改写 20 类），不变式违规同样为 **0**，
「多一次 spawn」41 条（无害，不计为分歧）。

## 文件结构

```
├── index.js          # RtkShellExecutor（按平台映射：
│                     # isRtkInvocation + rtkRewrite + execute；win32 → pwsh 基类，其余 → bash 基类）
├── lib/
│   ├── stats.js      # 读 rtk history.db（node:sqlite，只读，fail-open）
│   ├── http.js       # /rtk-stats/api 路由处理（过宿主连接栅栏）
│   └── stats-plugin.js # 统计路由的 cordis 插件（{inject, apply} 形态）
├── client/
│   └── client.js     # 对话框下方读数（__ModuleLoader__ 单文件模块，挂 composer dock 席位）
├── cordis.patch.yml  # bundle patch：禁用 pwsh/bash-sandbox + 插入 rtk-pwsh-shell / rtk-bash-shell / rtk-stats
├── package.json      # dsh.bundle.patch + dsh.client；无运行时 npm 依赖
├── test.js           # 零依赖验证套件（16 组）
├── README.md         # English
└── README_zh.md      # 中文（本文件）
```

## License

[MIT](LICENSE) © 2026 mengqi1436
