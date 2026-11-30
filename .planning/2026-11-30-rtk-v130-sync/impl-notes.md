# T3 实施记录 —— index.js / lib/ 按 rtk v1.3.0 对齐

依据：`.planning/2026-11-30-rtk-v130-sync/upstream-contract-matrix.md`（T1 取证，10 项契约矩阵）+ lead 复核补充的 commands 表迁移事实。
本机 rtk 实测版本：`rtk 1.3.0`（`~/.local/bin/rtk.exe --version`）。

## 一、改动清单（共 5 处，4 处在 index.js、1 处在 lib/stats.js）

| # | 文件:行（改后） | 类型 | 内容 |
|---|----------------|------|------|
| 1 | `index.js:3` | 注释 | 顶部能力描述 `rtk rewrite "<cmd>"` → `rtk rewrite -- "<cmd>"`（与改后 argv 一致） |
| 2 | `index.js:214-221` | 注释 | 递归守卫的上游行号从 1.2.1 的 `:832`/`:2004` 更新为 1.3.0 的 `:1050`/`:2224`，并注明 1.2.1 与 `bd7f87e` 的旧行号、以及「三处守卫文本逐字节相同」 |
| 3 | `index.js:295-297` | 注释 | exit-code 契约出处从 `rewrite_cmd.rs:110-125 in rtk 1.2.1` 改为「1.3.0 下 `run()` 起于 `:91`、exit 分支在 `:111-124`；1.2.1 同文在 `:110-125`」 |
| 4 | `index.js:321-334` | **代码 + 注释** | argv 由 `command.startsWith('-') ? ['rewrite','--',command] : ['rewrite',command]` 改为无条件 `['rewrite','--',command]`，删掉三目；注释改写为「对齐上游 delegate 契约」并保留 clap 原理说明 |
| 5 | `lib/stats.js:6-19` | 注释 | `-f json` 措辞改准确（1.3.0 下 `--history` 会多三块、各限 100 行、summary 8 字段不变），并新增一段说明「刻意不读新增列 `invocation_id`」的理由 |

**未改**：`test.js`（按纪律）、`client/client.js`、`package.json`、`cordis.patch.yml`、两份 README。`lib/stats.js` 的 SQL 一字未动。

## 二、逐项对照 T1 契约矩阵

### 第 1 项（退出码契约）—— 无影响，只更新注释出处
T1 结论：0/1/2/3 四值映射未变，exit 2 分支仍无 print，插件「无条件丢弃 exit-2 stdout」的前提继续成立。
我的处理：不动 `index.js` 的 `rtkRewrite` 分支逻辑（现 `:342-361`），只把文档注释的出处行号更新到 v1.3.0。**依据**：T1 实测 `diff <(show v1.2.1:rewrite_cmd.rs | sed -n 111,124p) <(show v1.3.0:…)` → `IDENTICAL`。

### 第 2 项（递归守卫宽窄）—— 无影响，只更新注释行号
T1 结论：v1.3.0 仍是字面 `starts_with("rtk ")`，插件 `isRtkInvocation` 在大小写/basename/env 前缀三个轴上「只宽不窄」，前提未被打破。
我的处理：`isRtkInvocation`（现 `:273-288`）逻辑零改动，仅注释行号更新。**依据**：`git show v1.3.0:src/discover/registry.rs | grep -n 'starts_with("rtk ")'` → `1050`/`2224`；1.2.1 → `832`/`2004`。

### 第 3 项（`--` 隔离）—— **本次唯一的代码改动**
改动前 `index.js:322`：`command.startsWith('-') ? ['rewrite', '--', command] : ['rewrite', command]`
改动后 `index.js:334`：`['rewrite', '--', command]`

理由（三重证据）：
1. **上游契约**：v1.3.0 的 `tests/rewrite_delegates_test.rs` 逐条要求 6 个官方 delegate 无条件传 `--`；`hooks/claude/rtk-rewrite.sh:59` = `REWRITTEN=$(env -u RTK_REWRITE_HOST rtk rewrite -- "$CMD" 2>/dev/null)`；rtk 自己的 help 示例 `src/lib.rs:1102` 也是 `rtk rewrite -- "$CMD"`。
2. **本机 1.3.0 实测 `--` 对非 dash 命令是惰性的**（逐条对照 exit code 与 stdout 长度，`same` = 两式 stdout 完全相等）：

```
rtk 1.3.0
CMD=[git status]              noDash=exit3/len14  iso=exit3/len14  same=YES
CMD=[ls -la]                  noDash=exit3/len10  iso=exit3/len10  same=YES
CMD=[git status && git diff]  noDash=exit3/len30  iso=exit3/len30  same=YES
CMD=[git log --oneline -5]    noDash=exit3/len24  iso=exit3/len24  same=YES
CMD=[cargo test --all]        noDash=exit3/len20  iso=exit3/len20  same=YES
CMD=[-h]                      noDash=exit0/len457 iso=exit1/len0    same=NO   <- 唯一危险面
CMD=[-x ls]                   noDash=exit1/len0   iso=exit1/len0    same=YES
```

3. **删掉一个分支**：唯一的危险面就是 leading-dash（`-h` 未隔离会 exit 0 + help 全文到 stdout，被当命令交给 shell，即 P1-1）。无条件传 `--` 把「危险面靠条件判断覆盖」变成「危险面结构性不存在」。

注释保留了 clap 原理（为什么需要 `--`），并补上 delegate 契约、`src/lib.rs:1102`、以及上面的实测结论。

### 第 4 项（MSYS signal 128+signal）—— 无影响，未改
T1 结论：`msys_signal` 只作用于 rtk 执行子进程时对退出码的解释，`rtk rewrite` 自身用字面 `process::exit(0/1/2/3)`。插件只判 0/1/2/3，其余走 fail-open（`index.js:358-361` 的 `else` 分支 warn + 原样执行），无需改。

### 第 5 项（exclude/swap 链）—— 无影响，未改
T1 结论：`chain_mentions_excluded` 唯一调用点在 `claude_pipeline.rs:232`，`rtk rewrite` 走 `rewrite_cmd::run` → `decision::decide`，不经过它。

### 第 6 项（行续接 deny/ask）—— 插件层无影响，未改代码
仍只产出 0/1/2/3 四值；exit 2 分支依旧无 print。行为面的新成因（续行合并后才命中的 ask/deny）属于 README 的退出码成因表，归 T4。

### 第 7 项（pipeline_log outcome）—— 无影响，未改
`rewrite_cmd.rs` 全文零 `println/eprintln`；pipeline.log 是文件且 rewrite 不经过它，不会污染 stdout 解析。

### 第 8 项（commands 表 schema）—— **SQL 不改，只补注释**（含 lead 复核补充）
T1 结论 + lead 复核：v1.3.0 `tracking.rs:695` 新增第三条 `add_column_if_missing(conn,"commands","invocation_id","TEXT")`（v1.2.1 只有 `:563` exec_time_ms、`:564` project_path 两条），实际库已迁移到 user_version=4，`PRAGMA table_info(commands)` 末尾多出可空列 `invocation_id`。

处理：`lib/stats.js:93-100` 的 `SELECT project_path, COUNT(*), SUM(saved_tokens), SUM(input_tokens), SUM(output_tokens), MAX(timestamp) FROM commands GROUP BY project_path` **一字未改** —— 全部是 1.2.1 已有且仍 NOT NULL 的列，新列可空、不进入投影与分组，聚合结果不变。
同时在 `lib/stats.js:14-19` 明确写下「刻意不读 `invocation_id`」及其理由：它只用于把 recall 事件归因回发起调用的那条命令（`gain -f json --history` 的 `output_accounting.commands_without_invocation_id` 就是这个口径），与「省了多少 token」无关 —— 避免将来有人看到这列以为漏读。

### 第 9 项（`gain -f json` 字段集）—— 无需改 `lib/stats.js` 的 SQL
summary 8 字段名与语义不变；插件不解析 `rtk gain` 的任何输出。T1 附 2 的新事实（`--history` 才多出 `output_accounting`/`commands`/`recall_events`，后两者各限 100 行）已写进 `lib/stats.js:6-12` 的注释，作为「我们直读表而不解析 JSON」的理由：**直读表能拿到全量聚合，不受那 100 行截断影响**。

### 第 10 项（命令族数量）—— 源码侧无需改
插件没有命令白名单（`index.js:40-42`），新增的 `rtk nix search` 规则自动生效。system 族清单补 `nix search` 属 README，归 T4。

## 三、自验输出（每次独占跑，无并发 rtk 进程）

### 改动前（基线，`git stash` 未使用，直接在改动前工作树上跑）
```
$ RTK_TEST_FAST=1 node test.js
总计 378 项：通过 378 / 失败 0 / 与契约不一致 0
RESULT: ALL PASS

$ node test.js
总计 615 项：通过 615 / 失败 0 / 与契约不一致 0
RESULT: ALL PASS
```

### 改动后
```
$ RTK_TEST_FAST=1 node test.js
总计 378 项：通过 373 / 失败 5 / 与契约不一致 0
RESULT: FAIL

$ node test.js
总计 615 项：通过 610 / 失败 5 / 与契约不一致 0
RESULT: FAIL
```

项数不变（378 / 615），失败 5 项，两种模式失败的是**同一组 5 条**。

## 四、预期变红的断言清单（T4 需要处理，本次未动 test.js）

失败的 5 条全部来自 `test.js` 的 **E1a 组（G_E1 = 'E1a. 以 - 开头的命令（假 rtk，任何环境都跑）'）**，位于 `test.js:916-925` 的「反向守护」循环：

| # | test.js 行 | 断言名 | 原因 |
|---|-----------|--------|------|
| 1 | `:922-924` | `正常命令「git status --short」→ 未被加 -- 隔离符` | 断言 `calls[0].isolated === false`，现在恒为 `true` |
| 2 | `:922-924` | `正常命令「ls -la」→ 未被加 -- 隔离符` | 同上 |
| 3 | `:922-924` | `正常命令「git status && git diff」→ 未被加 -- 隔离符` | 同上 |
| 4 | `:922-924` | `正常命令「git log --oneline -5」→ 未被加 -- 隔离符` | 同上 |
| 5 | `:922-924` | `正常命令「cargo test --all」→ 未被加 -- 隔离符` | 同上 |

这 5 条断言锁的是**旧设计意图**（「只有 dash 命令才隔离」），v1.3.0 契约下这个意图本身作废，所以它们变红是**预期的语义变更**，不是回归。

**没有变红的相邻断言**（已核对，说明改动未破坏别的面）：
- `test.js:919-920` 的 `正常命令「…」→ 被正常改写`（`eq(..., 'rtk ' + cmd)`）仍然绿 —— 假 rtk 收到 `['--', cmd]` 后走 `exit3` 分支照样吐 `rtk <cmd>`。
- `test.js:900-914` 的 E1a dashCases 全部仍绿（`isolated === true` 本来就期望 true）。
- `test.js:941-975` 的 E1b（真 rtk）全部仍绿：插件侧带 `--`、oracle 侧 `realRewrite`（`test.js:321`）不带 `--`，两者结果一致 —— 恰好交叉验证了上面「`--` 对非 dash 命令惰性」的实测结论。
- 全量比 FAST 多的 237 项（真 rtk 组 C2/F/G/E1b）无一变红。

### T4 该怎么改（建议，供参考）
1. **`test.js:916-925` 的反向守护反转语义**：把 `calls[0].isolated === false` 改成 `=== true`，断言名改成「正常命令「…」→ 也带 -- 隔离符（上游 delegate 契约）」，期望执行内容 `'rtk ' + cmd` 保持不变。
2. **让「未隔离」路径成为不可达**：假 rtk（`test.js:89-100`）现在是「未隔离且 dash → 吐 help」的模拟器；建议加一条断言 —— 跑完整套后检查 `rtkCalls()` 里**所有**调用的 `isolated` 均为 `true`，任何未来回退到「条件传 --」的改动立刻变红（比只测 5 条正常命令更严）。
3. **`test.js:72-73` 与 `:74-75` 的注释要改**：那里写的是「plugin 传 `['rewrite', cmd]` → scriptArgs = [cmd]」与「未隔离且命令以 `-` 开头 → HELP」，需要注明「插件现已恒传 `--`，未隔离分支只用于防回归取证，不再是被测代码的路径」。
4. **`test.js:951-966` 的成因取证保留**：它用 `execFile(real.bin, ['rewrite', cmd])` 与 `['rewrite','--',cmd]` 直接问 rtk，测的是 rtk 自身行为而非插件，与本次改动无关，仍应保留（并可顺手把 `-x ls` 这类「两式等价」的用例加进对照，证明 `--` 无害）。
5. **`realRewrite`（`test.js:317-328`）建议保留无 `--` 的调用形式**：它作为独立 oracle，与插件侧带 `--` 形成交叉验证；若也改成带 `--`，就失去了这层对照。

## 五、我认为该改但没敢改的地方

1. **`test.js` 全部** —— 纪律明确禁止，已按上面第四节给出精确的改法建议。
2. **`index.js:307-312` 里 `rewrite_cmd.rs:122` 的行号**：这段讲「exit 2 分支无 print」，引的是 1.2.1 的 `:122`；v1.3.0 下 `process::exit(2)` 在 `:122` 仍然成立（T1 已核对 `run()` 体逐字节相同），所以行号其实没错，但同一段注释里前面已改成「1.3.0 视角」，读起来版本口径略不一致。属吹毛求疵，未动以免与 T1 的「无影响」结论冲突。
3. **`index.js:40-42` 的命令族列表**（`cloud/dotnet/git/go/js/jvm/php/python/ruby/rust/scala/system/...`）：v1.3.0 在 system 族内新增了 `nix search` 路由，这行注释没提 nix。它是「没有白名单」的举例而非穷举，且有 `...` 兜底；补 nix 属 README 层面的族清单（T4 的 `README_zh.md:59`），故未动。
4. **`lib/stats.js` 是否该改用 `gain -f json --history` 的 `output_accounting`**：那里有 `retention_days`、`measurement_complete` 等直读表拿不到的口径。但它是 recall/归因视角的新指标，与当前 UI 展示的「省了多少 token」不是一回事，且引入 JSON 解析会放弃「直读表拿全量」的优势 —— 属产品决策，不是对齐任务，故未动，只把理由写进注释。
5. **`lib/` 与 `client/` 整个目录在 git 里是未跟踪状态**（`git status` → `?? lib/`、`?? client/`）：这意味着我改的 `lib/stats.js` 注释在 `git diff` 里看不到，只能靠 `git status` 的未跟踪目录体现。这是仓库既存状态，不属本任务范围，未处理。

## 六、证据索引

- 上游 delegate 契约：`D:/Code/_upstream/rtk` → `git show v1.3.0:tests/rewrite_delegates_test.rs`、`git show v1.3.0:hooks/claude/rtk-rewrite.sh`（`:59`）、`git show v1.3.0:src/lib.rs`（`:1102`）
- 递归守卫行号：`git show v1.3.0:src/discover/registry.rs | grep -n 'starts_with("rtk ")'` → `1050`/`2224`；v1.2.1 → `832`/`2004`
- exit 契约：`git show v1.3.0:src/hooks/rewrite_cmd.rs`（`run()` `:91`，exit 分支 `:111-124`）
- commands 表迁移：`git show v1.3.0:src/core/tracking.rs` → `:695` `add_column_if_missing(conn,"commands","invocation_id","TEXT")`
- 本机实测：`rtk 1.3.0`，`--` 惰性对照表见第二节第 3 项
- 测试日志：`/tmp/rtk-fast-after.log`、`/tmp/rtk-full-after.log`（本机临时目录，非仓库文件）
