# T5 独立审查与集成验收报告

- 审查人：final-reviewer（teammate），独立于 T1–T4 执行者
- 审查时间：2026-11-30 21:24–21:40（Asia/Shanghai）
- 工作目录：`D:/Code/DSH-Rtk-rewrite`（与 lead 共享文件系统）
- 判据来源：`.planning/2026-11-30-rtk-v130-sync/review-baseline.md` 的 16 条不变量 + task-5 的 7 项审查清单
- 纪律遵守：**未改任何源码**（index.js / test.js / README / lib / client / package.json / cordis.patch.yml 全部零改动），只写了本报告与两个只读探针
- 探针（可复现，已随报告提交）：
  - `.planning/2026-11-30-rtk-v130-sync/probe-stats.mjs` —— 真实 history.db + `readRtkStats` + `handleStatsRequest`
  - `.planning/2026-11-30-rtk-v130-sync/probe-client.mjs` —— 最小 window/document 替身跑 client/client.js

---

## 零、结论

> **有阻塞项（1 条 P0）。清掉 P0 后即为「可发布」。**

技术实现本身**全部通过**：两次测试全绿且项数只增不减、上游契约抽查无一处推翻结论、统计链路在真实 1.3.0 库上读数正常、客户端注册链完好、16 条不变量逐条成立。

唯一的 P0 不在代码里，在 **git 跟踪状态**：`lib/` 与 `client/` 下 4 个源文件仍是未跟踪状态，而 `package.json` 的 `files` 与 `exports` 已经引用它们。以 HEAD 为基准打包，产物会缺这 4 个文件，`dsh.client` / `./client` / `./lib/stats-plugin.js` 三个入口全部指向不存在的内容。

| 优先级 | 条数 | 是否阻塞发布 |
|---|---|---|
| P0 | 1 | **是** |
| P1 | 4 | 否（但应在本次交付内处理） |
| P2 | 4 | 否 |

---

## 一、上游证据抽查（task-5 清单第 1 项）

方法：`cd /d/Code/_upstream/rtk && git show v1.3.0:<path>` 逐条比对契约矩阵声称的「文件:行号」与内容。lead 已独立核过 registry.rs:1050/:2224、rewrite_cmd.rs run():91 与 exit :111-124、tracking.rs:695，本次**重点复核基线未覆盖的第 6、7 项**，并补核第 1/2/3/8/9/10 项共 **7 条**。

### 1.1 结论成立且行号准确的条目（6 条）

| # | 矩阵声称 | 实测 | 判定 |
|---|---|---|---|
| 1 | `rewrite_cmd.rs` v1.3.0 `run()` 在 :91，exit 分支 :111-124 | :91 `pub fn run(cmd: &str) -> anyhow::Result<()> {`；:111 `match decided {`；:120 `std::process::exit(3)`；:122 `exit(2)`；:123 `exit(1)`；:124 `}` | ✅ 完全相符 |
| 1 | v1.2.1 同文在 :110-125 | v1.2.1 :111-124 逐字节相同（:110 是 `}`、:125 是 `}`），`run()` 同样起于 :91 | ✅ 相符（区间略宽 1 行，内容无误） |
| 2 | v1.3.0 `registry.rs:1050` / `:2224`；v1.2.1 `:832` / `:2004` | v1.3.0 → `1050: if !has_compound && (trimmed.starts_with("rtk ") \|\| trimmed == "rtk")`、`2224: if cmd_part.starts_with("rtk ") \|\| cmd_part == "rtk"`；v1.2.1 → 832 / 2004，文本一字未变 | ✅ 完全相符 |
| 3 | 6 个官方 delegate 无条件传 `--`；`hooks/claude/rtk-rewrite.sh:59`；`src/lib.rs:1102`（v1.2.1 :1094） | `rewrite_delegates_test.rs` :12/:13/:14（sh）、:17（hermes）、:21（pi）、:25（openclaw）全部含 `"rewrite", "--"`；sh :59 = `REWRITTEN=$(env -u RTK_REWRITE_HOST rtk rewrite -- "$CMD" 2>/dev/null)`；lib.rs v1.3.0 :1102 / v1.2.1 :1094 | ✅ 完全相符 |
| 8 | `tracking.rs:695` invocation_id 迁移；CREATE TABLE :588-597 与 v1.2.1 :545-554 逐字段一致；`SchemaVersion::RecallAccounting = 4` 在 :524；v1.2.1 只有 :563/:564 两条 add_column | :695 `db::add_column_if_missing(conn, "commands", "invocation_id", "TEXT")?`；v1.3.0 :588 CREATE 的 8 个字段与 v1.2.1 :545 起的 8 个字段逐字相同；:524 `RecallAccounting = 4,`；v1.2.1 :563 exec_time_ms / :564 project_path | ✅ 完全相符 |
| 10 | `rules.rs:1078-1086` 是唯一新增 `rtk nix` 规则；`rtk_cmd:` 计数 97→98；`system/mod.rs:12 pub mod nix_cmd;` | :1078-1086 完全一致（pattern / rtk_cmd / rewrite_prefixes / category:"Infra" / savings_pct:70.0 / subcmd_savings:[("search",90.0)]）；`grep -c 'rtk_cmd:'` → v1.2.1=**97** / v1.3.0=**98**；system/mod.rs:12 = `pub mod nix_cmd;` | ✅ 完全相符 |

### 1.2 结论成立但**行号有偏差**的条目（第 6、7 项，共 3 处）

#### 第 6 项 permissions.rs（矩阵标为「重点复核」项）

矩阵原文：

> `src/hooks/permissions.rs:250` `check_command_with_rules_and_prefixes` 新增：… 否则用 `cmd.replace("\\\n","")`（bash 语义）与 `registry::collapse_line_continuations(cmd)`（`registry.rs:745`，替换为空格）各算一次

实测：

```
$ git show v1.3.0:src/hooks/permissions.rs | sed -n '250,252p'
   250  /// `check_command_with_rules` with the `transparent_prefixes` the rewrite
   251  /// strips, so a wrapper behind one of them is gated where the rewrite reaches it.
   252  pub(crate) fn check_command_with_rules_and_prefixes(

$ git show v1.3.0:src/discover/registry.rs | grep -n 'fn collapse_line_continuations'
959:pub(crate) fn collapse_line_continuations(s: &str) -> std::borrow::Cow<'_, str> {

$ git show v1.3.0:src/discover/registry.rs | sed -n '743,746p'
   743  /// asks only for the names the replaced pattern knew in that case.
   744  fn is_env_word(word: &str) -> bool {
   745      word == "env" || ENV_ASSIGN.is_match(word)      <-- 矩阵说这里是 collapse_line_continuations
   746  }
```

- **`registry.rs:745` 是实质错误**：该行是 `is_env_word` 的函数体。`collapse_line_continuations` 实际在 **:959**，偏差 **214 行**。矩阵这句是「第 6 项行为面新增」的核心机制依据之一，行号错会误导后续任何人按图索骥复核。
- `permissions.rs:250` 是**该函数的文档注释首行**，`pub(crate) fn` 在 :252。属「注释起行」的约定，偏差 2 行，可接受但应在矩阵里说明口径。

**其余机制描述全部正确**（逐行核对）：

```
:266  if matches!(verdict, PermissionVerdict::Defer | PermissionVerdict::Deny) || !cmd.contains('\\')
:271  let bash_joined = cmd.replace("\\\n", "");
:272  let space_joined = registry::collapse_line_continuations(cmd);
:289  if ruled_once_joined {
:290      PermissionVerdict::Defer
:31-34  /// A deny rule matched inside a shell wrapper's script, or an ask seen
        /// only once a line continuation is joined — RTK neither rewrites nor
        /// decides.
        Defer,
```

→ 矩阵对「先算 verdict、已是 Defer/Deny 或不含 `\` 直接返回、两个 joined 读数取并、Deny 优先、Ask 只在原 verdict 非 Ask 时升 Defer」的叙述**逐条与源码相符**，`PermissionVerdict::Defer` 文档扩写位置 :31-34 与矩阵的「:31-33」基本一致（差 1 行）。

#### 第 7 项 pipeline_log.rs（矩阵标为「重点复核」项）

| 矩阵声称 | 实测 | 偏差 |
|---|---|---|
| `LogEntry` 新增 `outcome: Option<String>` 在 `:40` | :40 `pub outcome: Option<String>,` | ✅ 无偏差 |
| `log_path()` 在 `:41` | :41 是结构体闭合 `}`；`log_path()` 在 **:43** | **+2** |
| `OpenOptions` 追加在 `:94` | :94 是 `let _ = std::fs::create_dir_all(parent);`；`OpenOptions` 在 **:96** | **+2** |
| `render()` 把 outcome 渲染进日志行（`:150-176`） | `render()` 函数起于 **:143**；outcome 段 :150-154；整行 `format!` :165-179 | 区间偏移 |
| 默认关闭（`pipeline-log.enabled` 标记文件） | :46-54 `marker_path()` / `enabled()` 读该标记文件 | ✅ 无偏差 |
| `rewrite_cmd.rs` 全文 grep `eprintln\|println` → 零命中 | `grep -c 'println\|eprintln'` → **0** | ✅ 无偏差 |

**第 7 项的核心结论（「无影响」）成立**：rewrite 路径不往 stdout 以外的任何流写，pipeline.log 是文件且 rewrite 不经过它。三处行号偏差都在「辅助定位」层面，不推翻结论。

### 1.3 抽查小结

- **7 条抽查，无一条结论被推翻**；矩阵的判定（第 3 项需改代码、第 1/2/6/8/10 项改文档、第 4/5/7/9 项无影响）与我的独立复核一致。
- **3 处行号偏差**（`registry.rs:745`→:959 为实质错误；`pipeline_log.rs:41`→:43、`:94`→:96 为 +2 漂移），全部落在「无影响」条目上，不影响任何交付决策，但属于证据链瑕疵 → **P1/P2**。

---

## 二、T2 升级复核（清单第 2 项）

### 2.1 zip sha256 vs 官方 checksums.txt

```
$ curl -fsSL https://github.com/rtk-ai/rtk/releases/download/v1.3.0/checksums.txt | grep windows-msvc
350863b6a2ad31f6a359b4ce63a644e3fe859be6fd070dd0ea971b2bd4c0b971  rtk-x86_64-pc-windows-msvc.zip

$ sha256sum /c/Users/Sjc/AppData/Local/Temp/rtk130/rtk-x86_64-pc-windows-msvc.zip
350863b6a2ad31f6a359b4ce63a644e3fe859be6fd070dd0ea971b2bd4c0b971  .../rtk-x86_64-pc-windows-msvc.zip
```

→ **MATCH**。T2 报告记录的 zip sha256 与官方清单**逐字符一致**。

### 2.2 现役二进制与版本独立复验

```
$ rtk --version
rtk 1.3.0
$ where rtk
C:\Users\Sjc\.local\bin\rtk.exe
$ sha256sum /c/Users/Sjc/.local/bin/rtk.exe
fceb3207ac8c09f1a460d20fc3d8a1d80a6a5cf2c9d5c8b57abaff3d96435938
$ ls -la /c/Users/Sjc/.local/bin/rtk.exe*
-rwxrwxrwx 18634752 Nov 30 20:47  rtk.exe                     <- 1.3.0
-rwxrwxrwx 18297856 Nov  8 14:44  rtk.exe.bak-0.49.0-rc620
-rwxrwxrwx 18560000 Nov 20 02:25  rtk.exe.bak-1.2.1           <- 回滚点仍在
```

- `--version` → **1.3.0**，与 T2 报告一致；
- 现役 sha256 `fceb3207…5938` 与 T2 报告记录**完全一致**；
- 字节数 18634752 与 T2 记录一致；
- 1.2.1 备份（18560000 字节）仍在，回滚路径有效。

### 2.3 T2 报告可信度

T2 的 9 条冒烟、`rewrite --help` 文本 diff、`gain -f json` 字段集、`nix search` 实测等结论，与我在 §五、§七 的独立实测**互相印证**（尤其「`nix build` exit 1 不改写、只有 `nix search` 是新增改写面」这条与任务预设不同的发现，我实测复现）。T2 报告**无发现**。

---

## 三、T3 代码改动复核（清单第 3 项）

### 3.1 改动只落在 index.js？

```
$ git diff --name-only
README.md
README_zh.md
cordis.patch.yml
index.js
package.json
test.js
```

`index.js` 的 diff 逐处核对（共 5 处 hunk，全部落在注释与 argv 构造）：

| # | 位置（改后） | 类型 | 内容 | 判定 |
|---|---|---|---|---|
| 1 | :3 | 注释 | `rtk rewrite "<cmd>"` → `rtk rewrite -- "<cmd>"` | ✅ 与改后 argv 一致 |
| 2 | :211-221 | 注释 | 递归守卫上游行号 :832/:2004 → :1050/:2224，并注明 `24ff2267` 与 `bd7f87e` 的旧行号、「三处守卫文本逐字节相同」 | ✅ 与 §1.1 第 2 项实测一致 |
| 3 | :292-299 | 注释 | exit 契约出处 `rewrite_cmd.rs:110-125 in rtk 1.2.1` → 「1.3.0 下 `run()` 起于 :91、exit 分支 :111-124；1.2.1 同文在 :110-125」 | ✅ 与 §1.1 第 1 项实测一致 |
| 4 | :318-334 | **代码 + 注释** | 三目 `command.startsWith('-') ? ['rewrite','--',command] : ['rewrite',command]` → 无条件 `['rewrite','--',command]`，三目**已删净** | ✅ 见 3.2 |
| 5 | :6-11 | 注释 | 新增「本模块只拥有 executor，统计读数在 lib/stats-plugin.js 与 client/client.js 两个条目」 | ⚠️ 见 3.4 |

**未发现顺手重构**：`isRtkInvocation`（:273-288）、`rtkRewrite` 的退出码分流（:342-361）、`execute()`（:373-401）逻辑体**零改动**，diff 里没有任何逻辑行被移动或改写。

### 3.2 argv 无条件 `--` 与三目删除（核心代码改动）

```
$ git diff index.js | grep -E '^[-+].*(rewrite|startsWith)'
-      command.startsWith('-') ? ['rewrite', '--', command] : ['rewrite', command],
+      ['rewrite', '--', command],
```

→ 三目**已彻底删除**，现在只有一种 argv 形态。

**独立实测支撑（本机 rtk 1.3.0，逐条对照 `--` 有无）**：

```
CMD=[git status]   noDash=exit3/len14  iso=exit3/len14  same=YES
CMD=[ls -la]       noDash=exit3/len10  iso=exit3/len10  same=YES
CMD=[-h]           noDash=exit0/len457 iso=exit1/len0   same=NO   <- 唯一危险面
CMD=[--help]       noDash=exit0/len1849 iso=exit1/len0  same=NO
CMD=[-hh]          noDash=exit0/len457 iso=exit1/len0   same=NO
CMD=[-v]           noDash=exit1/len0   iso=exit1/len0   same=YES
CMD=[--version]    noDash=exit1/len0   iso=exit1/len0   same=YES
CMD=[--]           noDash=exit1/len0   iso=exit1/len0   same=YES
CMD=[-H]           noDash=exit1/len0   iso=exit1/len0   same=YES
CMD=[-x ls]        noDash=exit1/len0   iso=exit1/len0   same=YES
```

`rtk rewrite -h`（未隔离）确实吐 457 字节 help 到 stdout 并 exit 0：

```
$ rtk rewrite '-h' | head -3
Rewrite a raw command to its RTK equivalent (single source of truth for hooks)
Usage: rtk.exe rewrite [OPTIONS] [ARGS]...
```

→ T3 的「无条件传 `--` 零副作用、且结构性消灭 help 泄漏面」判断**独立复核成立**，且我补测了 T3 实测表缺的 `--help`（1849 字节泄漏）与 `-hh`（457 字节泄漏）两条，结论方向一致。

### 3.3 顶部设计注释与 execute() 行为一致？

注释（index.js:33-37 + 新增 :40-44）声称：**「只有 rewrite 失败 fail-open；`super.execute` 的异常原样上抛」**，以及「统计读数在另两个条目，缺路由/缺席位都不影响改写」。

实现（index.js:373-401）：

```js
if (process.env.RTK_DISABLED === '1') return super.execute(spec);      // :377
if (isRtkInvocation(spec.command)) return super.execute(spec);         // :379
let rewritten = null;
try { rewritten = await rtkRewrite(spec.command); }                    // :387 只包 rewrite
catch (err) { warn(...); }
if (rewritten && rewritten !== spec.command) return super.execute({ ...spec, command: rewritten });
return super.execute(spec);                                            // :401 兜底
```

→ `try` **只包住 `rtkRewrite`**，`super.execute` 全部在 try 之外，注释与实现**逐句一致**。E0 组 13/13 全绿（`执行失败必须上抛`）佐证。**✅ 一致。**

### 3.4 ⚠️ T3 报告的「改动清单」与实际 diff 不一一对应

`impl-notes.md` §一 声称「共 5 处，4 处在 index.js、1 处在 lib/stats.js」，并说「**未改**：test.js、client/client.js、package.json、cordis.patch.yml、两份 README」。

但 `git diff` 显示 `index.js` 的 5 个 hunk 里，**第 5 处（:6-11 新增的「本模块只拥有 executor」段）不在 T3 清单里**；同时 `package.json`（+15 行，含 version 1.1.14→1.2.0、exports、files、dsh.client）、`cordis.patch.yml`（+6 行 rtk-stats 行）、`test.js`（+223 行 J/K 两组）、两份 README（+164 行统计章节）都出现在同一个工作区 diff 里。

**原因**：工作区里混有 **v1.2.0 统计读数功能**的既有未提交改动（baseline §1.1 已记录「v1.2.0 统计读数改动仍在工作区」）。T3/T4 报告的「改动清单」是**按自己这一轮改了什么**列的，而 `git diff` 呈现的是**整个工作区相对 HEAD 的累积差异**——两者不是同一个口径。

这不是缺陷（T3/T4 的归因对自身是准确的），但会让 lead 在集成时**误判改动面**：从 `git diff --stat` 看是「6 文件 +415/-52」，而 v1.3.0 对齐真正引入的只有 index.js 的 5 处注释/1 行代码 + test.js 的 1 条守护断言 + README 的版本/数字同步。→ **P1**，建议 lead 在提交时**拆成两个 commit**（统计功能一个、v1.3.0 对齐一个），否则 review 历史无法区分。

---

## 四、T4 测试文档复核（清单第 4 项）

### 4.1 没有删/放宽既有断言

```
$ git show HEAD:test.js | grep -c '\bcheck(\|\bcheckDivergence(\|\beq('
181
$ grep -c '\bcheck(\|\bcheckDivergence(\|\beq(' test.js
236
$ git diff test.js | grep '^-' | grep -E '\b(check|eq)\('
-        check(G_E1, `正常命令「${cmd}」→ 未被加 -- 隔离符`,
$ git diff test.js | grep '^-' | grep -v '^---' | grep -vE '^-\s*//' | grep -vE '^-\s*$'
-  //   plugin 传 ['rewrite', cmd]        → scriptArgs = [cmd]
-  //   plugin 传 ['rewrite', '--', cmd]  → scriptArgs = ['--', cmd]（P1-1 的修法）
-      // RTK_DISABLED=1：这是**插件自加**的开关（index.js:138），
-      // 3) 反向守护：正常命令不得被加 `--`（否则 rtk 会把 -- 当命令的一部分）
-        check(G_E1, `正常命令「${cmd}」→ 未被加 -- 隔离符`,
-          calls.length === 1 && calls[0].isolated === false,
```

- 被删的**非注释行只有 2 行**：一条 `check` 调用与它的条件表达式，即「`isolated === false`」→「`isolated === true`」的**语义反转**（5 条 false→true 是**收紧**，方向与旧意图相反）。
- **没有任何 `eq` 断言被删**，没有期望值被放宽，没有用例被跳过。调用点 181 → 236（+55）。
- ✅ **符合要求**。

### 4.2 README 标题数量与顺序

```
$ for f in README.md README_zh.md; do grep -c '^## ' $f; grep -c '^### ' $f; done
13  3      <- README.md
13  3      <- README_zh.md
```

逐条对应（实测行号）：

| # | README.md | README_zh.md | 对应 |
|---|---|---|---|
| 1 | :41 Supported command families | :38 支持的命令族 | ✅ |
| 2 | :101 Compatibility | :91 兼容性验证 | ✅ |
| 3 | :215 Requirements | :179 环境要求 | ✅ |
| 4 | :231 rtk version compatibility | :193 rtk 版本兼容性 | ✅ |
| 5 | :314 How It Works | :261 工作原理 | ✅ |
| 6 | :435 Install / Uninstall | :362 安装 / 卸载 | ✅ |
| 7 | :492 Stats readout (below the composer) | :410 统计读数（对话框下方） | ✅ |
| 8 | :531 Disabling | :442 禁用 | ✅ |
| 9 | :544 Known limitations | :454 已知局限 | ✅ |
| 10 | :573 Verification | :479 验证 | ✅ |
| 11 | :636 Behavioural parity | :531 行为对拍（parity） | ✅ |
| 12 | :706 File Layout | :588 文件结构 | ✅ |
| 13 | :724 License | :606 License | ✅ |
| **###** 1 | :76 Transparent prefixes rtk peels through | :69 rtk 会穿透的透明前缀 | ✅ |
| **###** 2 | :347 Failure safety | :292 失败安全语义 | ✅ |
| **###** 3 | :371 Key Design Decisions | :313 关键设计决策 | ✅ |

- `##` 各 **13**、`###` 各 **3**，顺序**逐条对应**，与 baseline §3.2/§3.3 完全一致。
- `###` 位置校验：README.md :76 落在 :41 与 :101 之间 ✅；:347/:371 落在 :314 与 :435 之间 ✅。README_zh.md :69 落在 :38 与 :91 之间 ✅；:292/:313 落在 :261 与 :362 之间 ✅。
- `grep '^# '` 各命中 2 次是代码块内的注释行（baseline 已说明），非标题。

### 4.3 43 → 41 有实跑依据

```
$ node .planning/2026-11-20-rtk-parity/lead-verify.mjs | tail -4
用例总数: 113
不变式违规(插件跳过但 rtk 会改写): 0
多一次 spawn(插件不跳但 rtk 无改写,无害): 41
RESULT: 不变式成立
```

- 实测 **41**，README 已改为 41（README.md:704「41 harmless extra spawns」、README_zh.md:586「41 条」），**全文无 43 残留**（`grep '43 '` 零命中）。
- ✅ **有实跑依据，改动正确**。

### 4.4 其他硬数字同步

| 断言 | 期望 | 实测 | 判定 |
|---|---|---|---|
| 测试组数 16 | 无 14 残留 | `grep '14 groups\|14 组'` → 零命中；16 出现在 README.md:576/:719、README_zh.md:482/:601 | ✅ |
| 12 个命令族 | 不改 | README.md:37、README_zh.md:42/:61 仍写 12（与 §1.1 第 10 项一致） | ✅ |
| 62 个 TOML 过滤器 | 不改 | README.md:67/:309、README_zh.md:61/:257 仍写 62 | ✅ |
| I 组 22 项 | 不改 | README.md:32、README_zh.md:30 仍写 22（实测 I 组 22/22） | ✅ |
| 47 条 / 0 分歧 | 不改 | 实测 probe-parity → `总用例: 47 \| 分歧(漏改写): 0` | ✅ |

---

## 五、独立跑测试（清单第 5 项）

两次均**独占跑**（无并发 rtk 进程，避免 baseline §2.2 记录的 `spawn EBUSY`）。

### 5.1 FAST 模式

```
$ RTK_TEST_FAST=1 node test.js
── A. rewrite 退出码契约  [32/32]
── B. rtk 缺失（ENOENT）  [5/5]
── C. 递归防护  [54/54]
── C2. 恒等守卫对拍（真 rtk）  [1/1]
── D. 失败安全  [35/35]
── D2. 同步异常（catch 分支）  [4/4]
── E0. 执行失败必须上抛（P0-1）  [13/13]
── E1a. 以 - 开头的命令（假 rtk，任何环境都跑）  [45/45]
── E1b. 以 - 开头的命令（真 rtk）  [1/1]
── E. 纯函数单测  [90/90]
── F. 复合命令与管道（真 rtk）  [1/1]
── G. 命令族冒烟（真 rtk）  [1/1]
── H. 模块契约  [23/23]
── I. 多端 bash 执行器  [22/22]
── J. 统计模块  [40/40]
── K. 客户端读数模块  [12/12]
总计 379 项：通过 379 / 失败 0 / 与契约不一致 0
RESULT: ALL PASS        (exit 0)
```

### 5.2 全量模式

```
$ node test.js
── C2. 恒等守卫对拍（真 rtk）  [97/97]
── E1b. 以 - 开头的命令（真 rtk）  [33/33]
── F. 复合命令与管道（真 rtk）  [42/42]
── G. 命令族冒烟（真 rtk）  [69/69]
总计 616 项：通过 616 / 失败 0 / 与契约不一致 0
RESULT: ALL PASS        (exit 0)
```

### 5.3 与基线/T4 报告对账

| 模式 | 基线（baseline） | T4 报告 | **本次独立实测** | 增量 | 判定 |
|---|---|---|---|---|---|
| FAST | 378 | 379 | **379 / 379 通过** | +1 | ✅ 只增不减 |
| 全量 | 615 | 616 | **616 / 616 通过** | +1 | ✅ 只增不减 |

- 组数 **16**，顺序 A→B→C→C2→D→D2→E0→E1a→E1b→E→F→G→H→I→J→K，与 baseline §2.1 一致 ✅（I2）
- FAST 占位：C2 / E1b / F / G 各 **1 项** ✅（I11）
- +1 项来源：E1a 组 44 → **45**，即新增的「全量守护」断言。
- 与 T4 报告的 379 / 616 **完全吻合**。

### 5.4 对拍脚本

```
$ node .planning/2026-11-20-rtk-parity/probe-parity.mjs
总用例: 47 | 分歧(漏改写): 0

$ node .planning/2026-11-20-rtk-parity/lead-verify.mjs
用例总数: 113 / 不变式违规: 0 / 多一次 spawn: 41 / RESULT: 不变式成立
```

→ I10 成立：47/0 与 113/0 **未退化**。

---

## 六、统计链路独立验证（清单第 6 项）

探针：`.planning/2026-11-30-rtk-v130-sync/probe-stats.mjs`（只读，`readOnly: true` 打开库）

### 6.1 真实 history.db 的 schema 现状

```
[1] resolveHistoryDb() = C:\Users\Sjc\AppData\Local\rtk\history.db
[2] PRAGMA user_version = [{"user_version":4}]
[3] tables = ["commands","parse_failures","hook_decisions","classifier_cache","engine_attribution","recall_events"]
[4] commands 列 = ["id:INTEGER NULLABLE","timestamp:TEXT NOTNULL","original_cmd:TEXT NOTNULL",
    "rtk_cmd:TEXT NOTNULL","input_tokens:INTEGER NOTNULL","output_tokens:INTEGER NOTNULL",
    "saved_tokens:INTEGER NOTNULL","savings_pct:REAL NOTNULL","exec_time_ms:INTEGER NULLABLE",
    "project_path:TEXT NULLABLE","invocation_id:TEXT NULLABLE"]
[5] 行数 = [{"n":20}]
[7] invocation_id 非空数 = [{"n":0}]
```

→ **库已迁移到 user_version=4**，`commands` 表末尾**确实多出可空列 `invocation_id`**（全部为 NULL），并新增 `recall_events` 表。与契约矩阵第 8 项、T3 impl-notes 的陈述**完全一致**。

### 6.2 聚合不受新列影响

```
[8] readRtkStats(cwd=本仓库) =
    {"ok":true,
     "total":{"commands":20,"saved":2057,"input":8639,"output":6582,"pct":23.8,"lastAt":"2026-11-19T20:50:31.34…"},
     "project":{"commands":2,"saved":201,"input":272,"output":71,"pct":73.9,"lastAt":"2026-11-19T19:06:05.15…"},
     "db":"C:\\Users\\Sjc\\AppData\\Local\\rtk\\history.db"}
[9]  normalizeProjectPath(cwd) = "d:/code/dsh-rtk-rewrite"
[10] readRtkStats(无 cwd) = ok:true, total 同上, project:null
```

交叉核对（直接用 SQL 算同样口径）：

```
[6] 按 project_path 分组 =
    {project_path:"\\\\?\\D:\\Code\\DSH-Rtk-rewrite", n:2, s:201, i:272, o:71}
    全部 8 个 project_path 合计 n=20, s=2057, i=8639, o=6582
```

→ `total`（20 命令 / 2057 saved / 23.8%）与 `project`（2 命令 / 201 saved / 73.9%）与 SQL 聚合**逐数字吻合**。
→ `lib/stats.js:93-100` 的 SELECT 只投影 `project_path / COUNT(*) / SUM(saved_tokens) / SUM(input_tokens) / SUM(output_tokens) / MAX(timestamp)`，**新列 `invocation_id` 既不投影也不分组**，因此不影响聚合。**✅ 结论成立。**
→ 长路径前缀 `\\\\?\\` 被 `normalizeProjectPath` 正确剥离并转小写，本项目两种写法都能命中（`project.commands=2` 而非 0）。

### 6.3 HTTP 路由契约

```
[11] GET /rtk-stats/api/health  = 200, cache-control: no-store, {"ok":true}
[12] GET /rtk-stats/api/summary = 200, cache-control: no-store, ok:true + total + project
[13] POST /rtk-stats/api/summary = 405, allow: "GET, HEAD", {"ok":false,"error":"method not allowed"}
[14] GET /rtk-stats/api/bogus   = 404, {"ok":false,"error":"unknown endpoint"}
[15] 栅栏 requestRejection=401  = 401, {"ok":false,"code":"UNAUTHORIZED","error":"unauthorized: …"}
[16] 会话 header.cwd 生效       = 200, project 取会话 cwd（覆盖 query 里故意写错的 D:/Code/wrong）
```

→ I15 成立：端点集合（health / summary）、`405 + Allow: GET, HEAD`、`Cache-Control: no-store`、连接栅栏 401 原样透出 + `UNAUTHORIZED` 码、会话 `header.cwd` 为项目权威（压过 query）——**逐条与源码 `lib/http.js:46-83` 一致**。

**本项无发现。**

---

## 七、客户端模块独立验证（清单第 7 项）

探针：`.planning/2026-11-30-rtk-v130-sync/probe-client.mjs`（造最小 `window.__ModuleLoader__` 与 `document` 替身）

```
[1] 模块 id = dsh-pwsh-rtk-rewrite
[2] factory 类型 = function
[3] exports keys = [ 'apply', 'inject' ]
[4] inject = ["slots","locale"]
[5] 注册轨迹 = ["effect:dsh-pwsh-rtk-rewrite: stats dock",
               "inject:conversation.composer.dock",
               "register:conversation.composer.dock/rtk-stats/order=5"]
[6] 样式注入次数 = 1
[rtk-rewrite] 宿主未提供 slots 服务，统计读数不会挂载
[7] 宿主缺 slots 时抛错 = null
```

→ **composer.dock 注册链完好**：`ctx.effect`（可卸载）→ `ctx.slots.inject('conversation.composer.dock')`（等席位就绪）→ `register({ id:'rtk-stats', order:5 })`。样式只注入一次；宿主缺 `slots` 时**软失败不抛**（只 warn），不会连累整条 apply 链。
→ 与 `client/client.js:164-199` 源码逐条一致，与 README 新增的「统计读数」章节描述一致。**本项无发现。**

---

## 八、16 条不变量逐条判定

| # | 不变量 | 判据 | 实测 | 判定 |
|---|---|---|---|---|
| I1 | 既有断言不得删（项数只增不减） | 全量 ≥615、FAST ≥378，失败 0 | 616 / 379，失败 0 | ✅ |
| I2 | 分组数/顺序不得改动 | 16 组，A→…→K | 16 组，顺序完全一致 | ✅ |
| I3 | 两条路径都 ALL PASS | 末尾均 RESULT: ALL PASS | 均 ALL PASS（exit 0） | ✅ |
| I4 | README 中英标题一一对应 | `##` 各 13、`###` 各 3，顺序对应 | 13/3、13/3，逐条对应 | ✅ |
| I5 | patch 三行 insert 齐全 + guard 互斥 | rtk-pwsh-shell / rtk-bash-shell / rtk-stats 都在；`!== 'win32'` 与 `=== 'win32'` 互补；原两行仍 disabled | cordis.patch.yml:7-8/:10-11 disabled；:15-18/:21-24 guard 互补；:29-30 rtk-stats | ✅ |
| I6 | 客户端 API 前缀与后端路由常量一致 | 三处 `/rtk-stats/api` 一致 | client/client.js:24 `const API = "/rtk-stats/api"`；lib/stats-plugin.js:18 `ROUTE_PREFIX`；lib/http.js 注释 + 实测路由命中 | ✅ |
| I7 | package.json 的 dsh 段与 exports/files 不得变形 | patch='./cordis.patch.yml'；platform='web'；inject 长度 1；exports 暴露 ./client 与 ./lib/stats-plugin.js；files 含 lib/client | 全部符合（package.json:6-19、:53-63） | ✅ |
| I8 | 顶部设计注释与 execute() 一致 | 注释「只 rewrite fail-open，super.execute 异常上抛」↔ 代码 try 只包 rtkRewrite | index.js:33-37 注释 ↔ :386-390 try 范围；E0 组 13/13 | ✅ |
| I9 | 注释/文档引用的行号与版本必须一致 | `index.js:NNN` 指向内容相符；rtk 版本引用与 `--version` 一致或标历史 | test.js:765 引 `index.js:377` → 实测 :377 = `if (process.env.RTK_DISABLED === '1') …` ✅；index.js 三处版本引用已改 1.3.0 口径 ✅ | ✅（含 P2 残留，见 §九 O1） |
| I10 | 行为对拍不得退化 | probe-parity 47/0；lead-verify 113/0 | 47/0、113/0（41 多余 spawn） | ✅ |
| I11 | FAST 语义不得破坏 | C2/E1b/F/G 各恰好 1 项 | 各 1/1 | ✅ |
| I12 | 单命令不得双重提交 | 恒等/失败/异常三况各 1 次；取消 0 次 | 相关断言 5 条全绿（`只调用一次 super.execute` 等） | ✅ |
| I13 | 改写后 spec 字段原样透传 | `原样透传` 断言 ≥12 | 实测 **12** | ✅ |
| I14 | 递归防护红线 | C 组 54 项全绿，无 `rtk rtk` | 54/54，FAST 与全量均绿 | ✅ |
| I15 | 统计读数三处契约不得单边改动 | health/summary、405+Allow、no-store、栅栏、席位 id/order/inject | 见 §六、§七，逐条命中 | ✅ |
| I16 | 改动范围不得越界 | 相对 baseline §1.1 只多出允许的文件；历史报告未被改写 | `git status` 仅多出 `.planning/2026-11-30-rtk-v130-sync/`、`.v130-body.md`；历史 planning 目录 81 个已跟踪文件**零改动** | ✅ |

**16 / 16 条全部成立。**

---

## 九、基线 5 条漂移（O1–O5）逐条复核

| # | 基线现象 | 现状证据 | 结论 |
|---|---|---|---|
| **O1** | 本机 rtk 已是 1.3.0，但 README 与 index.js 注释仍写 1.2.1 | index.js 三处版本引用（:215/:295/:327）**已改为 1.3.0 口径**；README 新增 1.3.0 版本表行（README.md:243 / README_zh.md:204），1.3.0 引用各 **12 处**、1.2.1 引用各 **13 处**且全部标注为「当时 / identical on 1.3.0 / 未对 1.3.0 重跑」 | **已修**（主问题）。**残留 P2**：README.md:293-307 / README_zh.md:245-258 的「develop 领先 147 提交、Cargo.toml 仍写 0.49.0、本机 **1.2.1** 已实现完整契约」整段仍是 2026-11-20 时点叙述，且「本机 1.2.1」在本机已是 1.3.0 的今天字面过时。T4 报告 §五.3/§五.4 已自认保留待 lead 确认 |
| **O2** | README 写 lead-verify「43 次多余 spawn」，实测 41 | README.md:704 = `41 harmless extra spawns`；README_zh.md:586 = `「多一次 spawn」41 条`；全文 `grep '43 '` 零命中；实跑 = 41 | **已修** ✅ |
| **O3** | test.js:761 注释引 `index.js:138`，实际在 :365 | test.js:765 现写「`index.js:377`，`process.env.RTK_DISABLED === '1'` 早退；曾写 index.js:138，T3 改动后行号漂移到 377」；实测 index.js:377 内容正确 | **已修** ✅ |
| **O4** | `lib/` 与 `client/` 仍未纳入 git 跟踪，但 package.json 的 files/exports 已引用它们 | `git status --porcelain --untracked-files=all` → `?? client/client.js`、`?? lib/http.js`、`?? lib/stats-plugin.js`、`?? lib/stats.js` **四个文件仍全部未跟踪** | **未修 → P0 阻塞** |
| **O5** | package.json version `1.2.0` 与 HEAD 的 1.1.14 release 提交不一致 | package.json:3 = `"version": "1.2.0"`；HEAD = `656012d chore(release): 1.1.14 [skip ci]` | **未修 → P1**（不是缺陷，是提交策略待定） |

---

## 十、临时文件与 .gitignore 建议（清单第 9 项）

### 10.1 `.v130-body.md`（仓库根，58 行，未跟踪）

内容是 rtk v1.3.0 的 release body 抄本（`## [1.3.0]…compare/v1.2.1...v1.3.0`、Features/Bug Fixes 列表）。

**建议：删除，或移到 `.planning/2026-11-30-rtk-v130-sync/` 内作为取证附件。不要加进 `.gitignore`。**
理由：这是一次性取证产物，与插件运行无关；加 ignore 只会让一个本该消失的文件永久留在工作区，且下次 `git status` 依然干净不了（ignore 只是隐藏）。放进 planning 目录则与「取证材料随任务归档」的既有惯例一致。

### 10.2 `.planning/2026-11-30-rtk-v130-sync/`（整个目录，未跟踪）

```
$ git ls-files .planning | wc -l
81
$ git ls-files .planning | cut -d/ -f2 | sort | uniq -c
      3 2026-10-03-rtk-update-check
      2 2026-10-24-dsh-0.2.1-rc.3
     47 2026-11-08-rtk-upstream-sync
     29 2026-11-20-rtk-parity
```

**结论：本目录应当随功能一起提交，不应加入 .gitignore。**
理由：
1. `.planning/` 下已有 **81 个文件被 git 跟踪**，覆盖 4 个历史任务目录 —— 本仓库的既定惯例就是「planning 报告入库」。
2. 现有 `.gitignore` 只忽略三类运行产物：`node_modules/`、`.planning/**/mutants/`、`.planning/**/fakebin/`、`.planning/**/fakedsh/`。**不忽略报告本身**。
3. `2026-11-08-rtk-upstream-sync/` 里就有 21 个 `probe-*.mjs` 被跟踪，所以本次我新增的 `probe-stats.mjs` / `probe-client.mjs` 也**符合入库惯例**（它们让报告每条结论都能一条命令复现）。

**具体建议**：
- `.planning/2026-11-30-rtk-v130-sync/` 整目录（5 份前置报告 + 本报告 + 2 个探针）随功能提交；
- `.v130-body.md` 删除或移入上述目录（改名如 `rtk-1.3.0-release-body.md`）；
- **不要改 `.gitignore`**。

---

## 十一、发现清单

### P0（1 条，阻塞发布）

#### P0-1 `lib/` 与 `client/` 的 4 个源文件未纳入 git 跟踪

**证据**

```
$ git status --porcelain --untracked-files=all | grep '^??'
?? client/client.js
?? lib/http.js
?? lib/stats-plugin.js
?? lib/stats.js
```

而 `package.json` 已引用它们：

```json
"exports": {
  ".": "./index.js",
  "./client": "./client/client.js",          <- 未跟踪
  "./lib/stats-plugin.js": "./lib/stats-plugin.js",   <- 未跟踪
  "./package.json": "./package.json"
},
"files": ["index.js", "lib", "client", "cordis.patch.yml", "README.md", "README_zh.md"],
```

`cordis.patch.yml:29-30` 的 `rtk-stats` 行也指向 `dsh-pwsh-rtk-rewrite/lib/stats-plugin.js`。

**影响**：以 HEAD 为基准打包/发布，产物**缺 4 个文件**；`npm pack` 的 `files` 白名单虽然会列 `lib`/`client`，但未跟踪文件不会被提交到仓库，任何从仓库检出构建的路径（CI、协作者、发布流水线）都拿不到它们。`dsh.client` 声明与 `exports` 全部指向不存在的内容。T3 对 `lib/stats.js` 的注释改动也因此**完全不出现在 `git diff` 里**（只能靠 `git status` 的未跟踪目录体现）。

**建议**：`git add lib/ client/` 后随功能提交。这是 v1.2.0 统计功能的前置条件，不属 v1.3.0 对齐引入，但**必须在发布前清掉**。

---

### P1（4 条）

#### P1-1 `package.json` version 1.2.0 与 HEAD 的 1.1.14 release 提交不一致（O5）

**证据**：`package.json:3 = "version": "1.2.0"`；`git log` HEAD = `656012d chore(release): 1.1.14 [skip ci]`。

**影响**：工作区已声明 1.2.0 但仓库没有任何 1.2.0 的提交/tag。若直接发布，tarball 版本号（1.2.0）与 git tag（1.1.14）会对不上；若先 release 再改，会多一个空版本。

**建议**：lead 在集成时明确提交策略 —— 推荐**一个 commit 带齐**（`新增(统计): rtk 节省读数` + `修复(rtk): 对齐 rtk 1.3.0 契约` 两个 commit 均可），随后由 release 流程打 1.2.0。**不要**在未提交功能的情况下单独推 version。

#### P1-2 E1a「全量守护」断言覆盖面名不副实

**证据**

```
$ RTK_TEST_FAST=1 node test.js | grep '全量守护'
   ok   全量守护：本组 1 次 rtk 调用无一例外都带 -- 隔离符
```

断言名与注释（test.js:941-943）声称「**本组所有用例跑完后**，调用日志里**每一条**都必须带 -- 隔离符……任何未来回退到「条件传 --」的改动，只要漏掉一条命令就变红」。

但 `resetRtkCalls()`（test.js:233-235，实现是 `rmSync(LOG_FILE)`）在 :935 刚把日志清空，紧接着 :936-939 只跑了 `'  -h'` 一条命令，:944 取到的 `allCalls` **只剩这 1 次调用**。

**影响**：这条断言的实际覆盖面 = 1 条命令，与它前面 :938 已覆盖的用例**完全重复**，新增价值接近零；而注释承诺的「全量」保护并不存在（回退到「条件传 --」时，若恰好只对非 dash 命令失效，这条断言**不会**变红 —— 因为本组最后一次调用是 dash 命令 `'  -h'`，无论如何都会带 `--`）。注释会误导后续维护者以为已有兜底。

**建议**（不阻塞发布，属断言质量问题）：
- 二选一：(a) 把 :935 的 `resetRtkCalls()` 移到 :941 之前删掉，让日志保留本组全部调用（E1a 共 11 + 5 + 1 = 17 次），断言才有「全量」含义；(b) 若刻意只想验最后一条，把断言名与注释改成如实描述（如「本组末次调用带 -- 隔离符」），不要用「全量/每一条」。
- 推荐 (a)：一行改动，兑现注释承诺。

#### P1-3 契约矩阵 `registry.rs:745` 行号错误（应 :959）

**证据**：见 §1.2 第 6 项。`git show v1.3.0:src/discover/registry.rs | sed -n '745p'` → `word == "env" || ENV_ASSIGN.is_match(word)`（`is_env_word` 函数体）；`collapse_line_continuations` 在 :959。

**影响**：第 6 项是本次唯一带来「行为面新增」的条目（行续接命令可能从 exit 3 掉到 1/2），行号错 214 行会让后续任何人按矩阵复核时直接扑空，进而怀疑整条结论。

**建议**：修正矩阵该处为 `registry.rs:959`（或直接引用函数名不引行号）。结论本身无需改。

#### P1-4 T3/T4 报告的「改动清单」与 `git diff` 归因口径不一致

**证据**：`impl-notes.md` §一 称「共 5 处，4 处在 index.js、1 处在 lib/stats.js」，并称「**未改** test.js / package.json / cordis.patch.yml / 两份 README」；但 `git diff --stat` = 6 文件 +415/-52（含 test.js +244、README +164、package.json +15、cordis.patch.yml +6）。index.js 的 5 个 hunk 里 :6-11 那段也不在 T3 清单内。

**原因**：工作区混有 **v1.2.0 统计读数功能**的既有未提交改动（baseline §1.1 已记录）。T3/T4 是按「本轮改了什么」列的，而 diff 呈现的是「整个工作区相对 HEAD 的累积差异」。

**影响**：lead 从 `git diff --stat` 看到的改动量是 v1.3.0 对齐实际改动量的 ~4 倍，容易误判本次任务的风险面与 review 重点。

**建议**：提交时**拆两个 commit**（`新增(统计): rtk 节省读数（stats/http/client/plugin + J/K 测试 + README 统计章节）` 与 `修复(rtk): 对齐 rtk 1.3.0 契约（argv 恒传 -- + 注释行号 + 测试守护）`），让历史可区分。若 lead 倾向单 commit，至少在 commit body 里说明两部分来源。

---

### P2（4 条）

#### P2-1 `pipeline_log.rs` 两处行号 +2 漂移

`log_path()` 矩阵写 :41 → 实际 :43；`OpenOptions` 矩阵写 :94 → 实际 :96；`render()` 矩阵写 :150-176（未给函数定义行）→ 函数起于 :143。结论（无影响）不受影响。

**建议**：矩阵该处行号校正，或统一改为「函数名 + 语义」不写行号。

#### P2-2 README 的 2026-11-20 时点叙述段字面过时

**证据**：README.md:293-307 / README_zh.md:245-258 —— 「develop 领先 147 提交、`Cargo.toml` 仍写 `0.49.0`、`CHANGELOG.md` 止于 `0.49.0`、**本机 1.2.1 已实现完整契约**」。v1.3.0 已是正式 tag，本机已是 1.3.0。

**影响**：读者会困惑「为什么说本机 1.2.1，而版本表里写 1.3.0 是当前」。段首虽有「At the 2026-11-20 check」/「2026-11-20 复核时」的时点标注，但后半句「本机 1.2.1 已实现完整契约」是**现在时**表述。

**建议**：不阻塞发布。择机把该段整体降级为「历史附录（2026-11-20 快照）」，或把最后一句改为「当时本机 1.2.1 已实现完整契约，2026-11-30 在 1.3.0 上复测结论相同」。T4 报告 §五.3/§五.4 已标注待 lead 确认，本次审查**同意 T4 保留的判断**（改写需重新核对上游 `Cargo.toml`/`CHANGELOG`/`git describe`，属新取证）。

#### P2-3 `.v130-body.md` 临时取证文件未清理

见 §10.1。建议删除或移入 planning 目录；**不要**加 .gitignore。

#### P2-4 `.planning/2026-11-30-rtk-v130-sync/` 的提交策略未定

见 §10.2。建议整目录随功能提交（与 81 个已跟踪 planning 文件、21 个已跟踪 probe 脚本的惯例一致）；**不要**加 .gitignore。

---

## 十二、lead 集成前必须处理的清单

按执行顺序：

1. **[P0] `git add lib/ client/`** —— 4 个未跟踪源文件入库。不处理则发布产物必缺文件。
2. **[P1] 定提交策略**：拆两个 commit（统计功能 / v1.3.0 对齐），或单 commit 但在 body 里说明两部分来源；随后处理 `package.json` version 1.2.0 与 HEAD 1.1.14 的推进关系（O5）。
3. **[P1] 修 E1a「全量守护」**（test.js:935 删掉 `resetRtkCalls()`，或把断言名/注释改成如实描述）—— 一行改动，兑现注释承诺。改完重跑 FAST 与全量确认仍 ALL PASS。
4. **[P1] 修契约矩阵 `registry.rs:745` → `:959`** —— 证据链校正，避免后续复核扑空。
5. **[P2] 清理 `.v130-body.md`**（删除或移入 `.planning/2026-11-30-rtk-v130-sync/`）。
6. **[P2] `.planning/2026-11-30-rtk-v130-sync/` 随功能提交**；不改 `.gitignore`。
7. **[P2] 择机把 README 的 2026-11-20 时点段降级为历史附录**（不阻塞发布）。
8. **[P2] 校正 `pipeline_log.rs:41/:94` 行号**（可并入第 4 项一并处理）。

**清掉第 1 项后即可发布**；第 2–4 项建议同批处理（成本低、收益明确）；第 5–8 项可发布后跟进。

---

## 十三、审查边界声明

- 本次**未修改任何源码**：`index.js` / `test.js` / `README.md` / `README_zh.md` / `package.json` / `cordis.patch.yml` / `lib/` / `client/` 全部零改动（`git diff --name-only` 与本次审查开始时完全一致）。
- 本次**未执行** `git commit` / `git push` / `npm publish`。
- 本次**未改动** `/d/Code/_upstream/rtk`（只读 `git show`）。
- 本次新增文件仅 3 个，全在 task-5 的 writeScope 内：本报告 + `probe-stats.mjs` + `probe-client.mjs`。
- 未覆盖项（超出 task-5 范围，如实声明）：静态 PE 取证未对 1.3.0 二进制重跑（T4 已在 README 显式标注该路仍是 1.2.1 产物）；真实桌面端 UI 渲染未做浏览器场景验证（client 探针只覆盖注册契约与软失败，组件视觉不在本任务范围）。
